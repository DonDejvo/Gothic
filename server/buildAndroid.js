// Android app (.apk) of the built game (Build Game, user request: a native app, the game inside, offline).
//
// Made with the Android SDK that Android Studio installs (build-tools: aapt2, d8, zipalign, apksigner; a platform's
// android.jar) and a JDK (javac, keytool): no Gradle, nothing downloaded. Steps:
//   1. sources: AndroidManifest.xml, the icon, one Java activity (MainActivity, below)
//   2. javac -> .class, d8 -> classes.dex
//   3. aapt2 compile + link: the APK with the manifest and the icon
//   4. classes.dex + the game as assets/game/ added (server/archive.js; game.pack stored uncompressed: streamed straight
//      out of the APK), zipalign, apksigner with the debug key of Android Studio
//      (~/.android/debug.keystore; made with keytool if missing). A debug-signed app installs fine from a file;
//      the Play Store would need your own key.
//
// The app: a full-screen WebView (landscape, screen kept on) showing https://appassets.androidplatform.net/, whose
// requests the app answers from its assets (a secure https origin: module scripts, fetch and WebGPU work). If this
// phone's WebView has no WebGPU, the app serves the same files on http://localhost:<port> itself and opens them in
// Chrome (localhost is secure too), so the game still runs.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { newEntry, readZip, storedEntry, writeZip } from './archive.js';

const run = promisify(execFile);
const MIN_SDK = Number(process.env.GAME_ANDROID_MIN_SDK) || 31; // Android 12 (the game's WebGPU target); the env value only for testing on old emulators

/** The Android SDK folder (ANDROID_HOME / ANDROID_SDK_ROOT / where Android Studio puts it), or null. */
export function findAndroidSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
    join(homedir(), 'Library', 'Android', 'sdk'),
    join(homedir(), 'Android', 'Sdk'),
  ].filter(Boolean);
  return candidates.find((d) => existsSync(join(d, 'build-tools')) && existsSync(join(d, 'platforms'))) ?? null;
}

/** A JDK's bin folder with javac (JAVA_HOME, Android Studio's bundled one, or the PATH). */
function findJdkBin() {
  const exe = process.platform === 'win32' ? 'javac.exe' : 'javac';
  const candidates = [
    process.env.JAVA_HOME && join(process.env.JAVA_HOME, 'bin'),
    process.platform === 'win32' && join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Android', 'Android Studio', 'jbr', 'bin'),
    process.platform === 'darwin' && '/Applications/Android Studio.app/Contents/jbr/Contents/Home/bin',
  ].filter(Boolean);
  return candidates.find((d) => existsSync(join(d, exe))) ?? ''; // '' = javac / keytool from the PATH
}

const newest = async (dir) => (await readdir(dir)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);

/**
 * @param {{ webDir: string, out: string, name: string, icon: Uint8Array, progress: { update: (f: number) => void } }} options
 * @returns {Promise<string>}  the .apk path relative to out
 */
export async function buildAndroid({ webDir, out, name, icon, progress }) {
  const sdk = findAndroidSdk();
  if (!sdk) throw new Error('Android: no Android SDK found. Install Android Studio (it installs the SDK), or set ANDROID_HOME.');
  const bt = join(sdk, 'build-tools', await newest(join(sdk, 'build-tools')));
  const platforms = (await readdir(join(sdk, 'platforms'))).filter((p) => /^android-\d+$/.test(p));
  if (!platforms.length) throw new Error('Android: the SDK has no platform (android-XX): install one in Android Studio > SDK Manager.');
  const platform = platforms.sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1])).at(-1);
  const androidJar = join(sdk, 'platforms', platform, 'android.jar');
  const targetSdk = Number(platform.split('-')[1]);
  const jdk = findJdkBin();
  const tool = (dir, n, ext = '') => join(dir, process.platform === 'win32' ? n + ext : n);
  const javac = jdk ? join(jdk, process.platform === 'win32' ? 'javac.exe' : 'javac') : 'javac';
  const keytool = jdk ? join(jdk, process.platform === 'win32' ? 'keytool.exe' : 'keytool') : 'keytool';
  // .bat tools need a shell on Windows
  const exec = (file, args) => run(file, args, { maxBuffer: 64 << 20, shell: file.endsWith('.bat') });

  const id = `com.game.${name.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'app'}`;
  const work = join(out, '.android');
  await rm(work, { recursive: true, force: true });
  const src = join(work, 'src', ...id.split('.'));
  await mkdir(src, { recursive: true });
  await mkdir(join(work, 'res', 'mipmap'), { recursive: true });
  await mkdir(join(work, 'classes'), { recursive: true });
  await mkdir(join(work, 'dex'), { recursive: true });

  // 1. sources
  await writeFile(join(work, 'AndroidManifest.xml'), MANIFEST.replaceAll('$ID$', id).replaceAll('$NAME$', xml(name)).replaceAll('$MIN$', String(MIN_SDK)).replaceAll('$TARGET$', String(targetSdk)));
  await writeFile(join(work, 'res', 'mipmap', 'ic_launcher.png'), icon);
  await writeFile(join(src, 'MainActivity.java'), MAIN_ACTIVITY.replaceAll('$ID$', id));
  progress.update(0.1);

  // 2. Java -> dex
  await exec(javac, ['-source', '11', '-target', '11', '-encoding', 'UTF-8', '-nowarn', '-classpath', androidJar, '-d', join(work, 'classes'), join(src, 'MainActivity.java')]);
  const classes = [];
  const walk = async (d) => {
    for (const e of await readdir(d, { withFileTypes: true })) e.isDirectory() ? await walk(join(d, e.name)) : classes.push(join(d, e.name));
  };
  await walk(join(work, 'classes'));
  await exec(tool(bt, 'd8', '.bat'), ['--release', '--min-api', String(MIN_SDK), '--lib', androidJar, '--output', join(work, 'dex'), ...classes]);
  progress.update(0.3);

  // 3. resources + manifest + assets
  await exec(tool(bt, 'aapt2', '.exe'), ['compile', '-o', join(work, 'res.zip'), '--dir', join(work, 'res')]);
  const unsigned = join(work, 'base.apk');
  await exec(tool(bt, 'aapt2', '.exe'), [
    'link', '-o', unsigned, '-I', androidJar, '--manifest', join(work, 'AndroidManifest.xml'),
    '--min-sdk-version', String(MIN_SDK), '--target-sdk-version', String(targetSdk),
    join(work, 'res.zip'),
  ]);
  progress.update(0.6);

  // 4. + classes.dex + the game as assets/game/ (added here, not by aapt2: on Windows it wrote "\" into the paths;
  // game.pack stored uncompressed: read straight out of the APK), align, sign
  const assets = [];
  const add = async (dir, rel) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.isDirectory()) await add(join(dir, e.name), `${rel}${e.name}/`);
      else if (!/\.(bat|ps1|sh)$|^README\.txt$/.test(e.name)) {
        const data = await readFile(join(dir, e.name));
        assets.push(e.name.endsWith('.pack') ? storedEntry(`assets/game/${rel}${e.name}`, data) : newEntry(`assets/game/${rel}${e.name}`, data));
      }
    }
  };
  await add(webDir, '');
  const withDex = join(work, 'dex.apk');
  await writeZip(withDex, [...(await readZip(unsigned)), newEntry('classes.dex', await readFile(join(work, 'dex', 'classes.dex'))), ...assets]);
  const aligned = join(work, 'aligned.apk');
  await exec(tool(bt, 'zipalign', '.exe'), ['-f', '-p', '4', withDex, aligned]);
  progress.update(0.75);
  const ks = join(homedir(), '.android', 'debug.keystore');
  if (!existsSync(ks)) {
    await mkdir(join(homedir(), '.android'), { recursive: true });
    await exec(keytool, ['-genkeypair', '-keystore', ks, '-storepass', 'android', '-keypass', 'android', '-alias', 'androiddebugkey', '-dname', 'CN=Android Debug,O=Android,C=US', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000']);
  }
  const file = `android/${slugFile(name)}.apk`;
  await mkdir(join(out, 'android'), { recursive: true });
  await exec(tool(bt, 'apksigner', '.bat'), ['sign', '--ks', ks, '--ks-pass', 'pass:android', '--key-pass', 'pass:android', '--ks-key-alias', 'androiddebugkey', '--out', join(out, file), aligned]);
  await rm(join(out, `${file}.idsig`), { force: true });
  await rm(work, { recursive: true, force: true });
  return file;
}

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const slugFile = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'game';

const MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="$ID$" android:versionCode="1" android:versionName="1.0">
  <uses-sdk android:minSdkVersion="$MIN$" android:targetSdkVersion="$TARGET$" />
  <!-- the local server of the Chrome fallback (localhost only) -->
  <uses-permission android:name="android.permission.INTERNET" />
  <application android:label="$NAME$" android:icon="@mipmap/ic_launcher" android:hardwareAccelerated="true" android:allowBackup="false">
    <activity android:name=".MainActivity" android:exported="true" android:screenOrientation="sensorLandscape"
      android:theme="@android:style/Theme.Black.NoTitleBar.Fullscreen"
      android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize|keyboard|keyboardHidden|navigation|uiMode|density">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
    </activity>
  </application>
</manifest>
`;

const MAIN_ACTIVITY = `package $ID$;

import android.app.Activity;
import android.content.Intent;
import android.content.res.AssetFileDescriptor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.HashMap;
import java.util.Map;

/**
 * The game (made by the engine's Build Game): a full-screen WebView showing the page from the app's assets under a
 * secure https address. Without WebGPU in this WebView: the same files on http://localhost in Chrome.
 */
public class MainActivity extends Activity {
  private static final String HOST = "appassets.androidplatform.net";
  private static final int PORT = 8087;
  private WebView web;
  private boolean serving;
  private boolean inChrome;

  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON | WindowManager.LayoutParams.FLAG_FULLSCREEN);
    web = new WebView(this);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setMediaPlaybackRequiresUserGesture(false);
    web.setWebViewClient(new WebViewClient() {
      @Override
      public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri u = request.getUrl();
        if (!HOST.equals(u.getHost())) return null;
        return asset(u.getPath());
      }

      @Override
      public void onPageFinished(WebView view, String url) {
        // no usable WebGPU in this WebView (no API, or no adapter for this GPU): the game in Chrome instead (served by
        // this app on localhost). Asked like the game asks (requestAdapter: asynchronous, answers through GameApp).
        view.evaluateJavascript(
            "(async () => { let ok = false; try { ok = !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch (e) {} if (!ok) GameApp.noWebGpu(); })()",
            null);
      }
    });
    web.addJavascriptInterface(new Object() {
      @JavascriptInterface
      public void noWebGpu() {
        runOnUiThread(MainActivity.this::openInChrome);
      }
    }, "GameApp");
    setContentView(web);
    immersive();
    web.loadUrl("https://" + HOST + "/index.html");
  }

  @Override
  public void onWindowFocusChanged(boolean focus) {
    super.onWindowFocusChanged(focus);
    if (focus) immersive();
  }

  private void immersive() {
    getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
  }

  private static String mime(String path) {
    if (path.endsWith(".html")) return "text/html";
    if (path.endsWith(".js")) return "text/javascript";
    if (path.endsWith(".css")) return "text/css";
    if (path.endsWith(".json") || path.endsWith(".webmanifest")) return "application/json";
    if (path.endsWith(".wasm")) return "application/wasm";
    if (path.endsWith(".png")) return "image/png";
    return "application/octet-stream";
  }

  private static String clean(String path) {
    if (path == null || path.equals("/") || path.isEmpty()) return "index.html";
    String p = path.startsWith("/") ? path.substring(1) : path;
    return p.contains("..") ? "index.html" : p;
  }

  /** Size of an asset (stored uncompressed, like game.pack), or -1. */
  private long length(String p) {
    try (AssetFileDescriptor fd = getAssets().openFd("game/" + p)) {
      return fd.getLength();
    } catch (IOException e) {
      return -1;
    }
  }

  private WebResourceResponse asset(String path) {
    String p = clean(path);
    try {
      InputStream in = getAssets().open("game/" + p);
      Map<String, String> headers = new HashMap<>();
      long n = length(p);
      if (n >= 0) headers.put("Content-Length", String.valueOf(n)); // (the loading progress of game.pack)
      return new WebResourceResponse(mime(p), null, 200, "OK", headers, in);
    } catch (IOException e) {
      return new WebResourceResponse("text/plain", null, 404, "Not Found", new HashMap<>(), null);
    }
  }

  // ---- fallback: a tiny web server for this app's game files on localhost, shown in Chrome

  /**
   * The game in Chrome: start the local server, show the app's own "Play" screen (what you see when coming back to
   * the app; it stays open, so Android keeps the server running while Chrome loads), open Chrome.
   */
  private void openInChrome() {
    if (!serving) {
      serving = true;
      Thread t = new Thread(this::serve, "game-server");
      t.setDaemon(true);
      t.start();
    }
    if (!inChrome) {
      inChrome = true;
      LinearLayout box = new LinearLayout(this);
      box.setOrientation(LinearLayout.VERTICAL);
      box.setGravity(Gravity.CENTER);
      box.setBackgroundColor(Color.BLACK);
      TextView text = new TextView(this);
      text.setText("This phone's built-in web view can't run the game's graphics, so it runs in Chrome.");
      text.setTextColor(Color.LTGRAY);
      text.setGravity(Gravity.CENTER);
      text.setPadding(48, 0, 48, 32);
      Button play = new Button(this);
      play.setText("Play");
      play.setOnClickListener((v) -> launchChrome());
      box.addView(text);
      box.addView(play);
      setContentView(box);
    }
    launchChrome();
  }

  private void launchChrome() {
    Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("http://localhost:" + PORT + "/index.html"));
    i.setPackage("com.android.chrome");
    try {
      startActivity(i);
    } catch (Exception e) {
      i.setPackage(null); // no Chrome: any browser
      startActivity(i);
    }
  }

  private void serve() {
    try (ServerSocket server = new ServerSocket(PORT, 16, InetAddress.getByName("127.0.0.1"))) {
      while (true) {
        Socket c = server.accept();
        new Thread(() -> answer(c)).start();
      }
    } catch (IOException e) {
      serving = false;
    }
  }

  private void answer(Socket c) {
    try (Socket s = c; InputStream in = s.getInputStream(); OutputStream out = s.getOutputStream()) {
      // the whole request head, up to the empty line: closing with unread request bytes resets the connection
      // (the browser can then lose the end of the response)
      StringBuilder head0 = new StringBuilder();
      int ch;
      while ((ch = in.read()) != -1) {
        head0.append((char) ch);
        int len = head0.length();
        if (len >= 4 && head0.charAt(len - 1) == '\\n' && head0.charAt(len - 3) == '\\n') break;
        if (len > 65536) return;
      }
      String[] parts = head0.toString().split("\\r?\\n")[0].trim().split(" ");
      String p = clean(parts.length > 1 ? Uri.decode(parts[1].split("\\\\?")[0]) : "/");
      InputStream file;
      try {
        file = getAssets().open("game/" + p);
      } catch (IOException e) {
        out.write("HTTP/1.1 404 Not Found\\r\\nContent-Length: 0\\r\\nConnection: close\\r\\n\\r\\n".getBytes());
        return;
      }
      long n = length(p);
      String head = "HTTP/1.1 200 OK\\r\\nContent-Type: " + mime(p) + "\\r\\n" + (n >= 0 ? "Content-Length: " + n + "\\r\\n" : "") + "Connection: close\\r\\n\\r\\n";
      out.write(head.getBytes());
      byte[] buf = new byte[1 << 16];
      int r;
      while ((r = file.read(buf)) > 0) out.write(buf, 0, r);
      file.close();
      out.flush();
      s.shutdownOutput(); // everything sent: end the response cleanly
    } catch (IOException e) {
      // the browser went away
    }
  }
}
`;
