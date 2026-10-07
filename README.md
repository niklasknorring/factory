# Factory

Local control panel for coding-agent issue loops. It reads a target repo's
markdown backlog, runs Claude Code headless on one issue at a time, checks
the result in code, and shows progress in a web UI on `127.0.0.1`.

Status: scaffold. See `.scratch/factory-v1/PRD.md` for the plan.

```
npm install
cp factory.example.json factory.json   # set your target paths
npm run dev                            # open http://127.0.0.1:4701
```

Some designs (envelope + gates, SQLite trace, in-session correction) are
derived from [Super Simple Software Factory](https://github.com/disler/super-simple-software-factory) (MIT).
