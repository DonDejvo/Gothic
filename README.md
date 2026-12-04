# Gothic engine

Browser engine (plain JavaScript + WebGPU) for a small Gothic-style open world, with its own content tools:
World Editor, Texture Lab, Model Lab. Game data lives in **projects** (folders with `project.json`), not in
this repository; see `docs/formats.md` section 0.

```
npm install
npm run dev      # engine with hot reload (HTTPS, also reachable from a phone on the same Wi-Fi)
npm run build    # build the whole engine into dist/
npm start        # run the built engine: http://localhost:5173
npm test
```

Open the engine, then File > New Project / Open Project. The engine remembers the last project, tool and
graphics settings (`.engine/state.json`, git-ignored).
