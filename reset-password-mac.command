#!/bin/bash
# Reset a password (forgotten password). Stops the system first, which also clears login lockouts.
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo "Node.js is not installed. Install it from https://nodejs.org"; read -p "Press Enter"; exit 1; }
for pid in $(lsof -ti tcp:3000 -sTCP:LISTEN 2>/dev/null); do
  ps -p "$pid" -o comm= | grep -q node && kill "$pid"
done
sleep 1
read -p "Username (Enter = admin) / اسم المستخدم: " RESET_USERNAME
RESET_USERNAME=${RESET_USERNAME:-admin}
while true; do
  read -s -p "New password (8+ characters) / كلمة المرور الجديدة: " NEW_PASSWORD; echo
  RESET_USERNAME="$RESET_USERNAME" NEW_PASSWORD="$NEW_PASSWORD" node --disable-warning=ExperimentalWarning server/db/reset-password.js && break
done
exec ./start-mac.command
