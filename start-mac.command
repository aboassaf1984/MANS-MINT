#!/bin/bash
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install it from https://nodejs.org then run this file again."
  open https://nodejs.org; read -p "Press Enter to close"; exit 1
fi
# Stop an older copy of this system that is still running on port 3000 (only Node.js processes).
for pid in $(lsof -ti tcp:3000 -sTCP:LISTEN 2>/dev/null); do
  if ps -p "$pid" -o comm= | grep -q node; then echo "Stopping the old copy of the system..."; kill "$pid"; sleep 1; fi
done
[ -d node_modules/@anthropic-ai/sdk ] || npm install
[ -f data/maintenance.db ] || npm run seed
echo "http://localhost:3000   user: admin   password: Passw0rd!   (close this window to stop)"
(sleep 2; open http://localhost:3000) &
npm start
