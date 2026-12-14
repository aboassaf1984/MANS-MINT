#!/bin/bash
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install it from https://nodejs.org then run this file again."
  open https://nodejs.org; read -p "Press Enter to close"; exit 1
fi
[ -d node_modules/@anthropic-ai/sdk ] || npm install
[ -f data/maintenance.db ] || npm run seed
echo "http://localhost:3000   user: admin   password: Passw0rd!   (close this window to stop)"
(sleep 2; open http://localhost:3000) &
npm start
