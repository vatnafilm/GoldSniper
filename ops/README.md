# Deploying GoldSniper (git worktrees, safe restart)

Server layout (`/opt/goldsignal`):

| Path | What |
|---|---|
| `repo.git` | bare repo; the laptop pushes here (`git push live main`) |
| `releases/<sha>` | one git worktree per deployed commit (5 newest kept) |
| `current` | link to the live release (systemd `WorkingDirectory`) |
| `previous` | the release that was live before the last deploy |
| `data/` | live data, keys, logins, trades: shared, never in git |
| `modules/<lock-hash>` | `node_modules`, shared by releases with the same package-lock |
| `deploys.log` | every deploy, rollback and abort |

Ship from the laptop: commit to `main`, then

```bash
ops/ship.sh
```

It pushes to GitHub and to the server, builds the release, checks the code, **waits until no trade is open**
(`ops/flat-check.sh`: signal Auto trade, AI Bot, Strategy D, member bots; up to 30 min, then gives up and changes nothing),
switches `current`, restarts and checks the site answers. If the site does not answer it switches back by itself.
Downtime is the restart only (about 5-10 s). Restarts are at least 3 minutes apart (Exness rate limit).

Go back to the previous release (same safety):

```bash
ssh -i ~/.ssh/max_studio_vps root@134.209.111.12 'bash /opt/goldsignal/current/ops/rollback.sh'
```
