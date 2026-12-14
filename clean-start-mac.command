#!/bin/bash
# Clean start: deletes all demo data (a backup is kept) and creates an empty system with one admin account.
cd "$(dirname "$0")"
echo "=========================================================="
echo "  CLEAN START - deletes ALL demo data (a backup is kept)"
echo "  بدء نظيف - يحذف كل البيانات التجريبية (مع حفظ نسخة احتياطية)"
echo "=========================================================="
command -v node >/dev/null 2>&1 || { echo "Node.js is not installed. Install it from https://nodejs.org"; read -p "Press Enter"; exit 1; }
read -p "Type Y then Enter to continue / اكتب Y ثم Enter للمتابعة: " OK
[ "$OK" = "Y" ] || [ "$OK" = "y" ] || { echo "Cancelled. Nothing was changed."; exit 0; }
for pid in $(lsof -ti tcp:3000 -sTCP:LISTEN 2>/dev/null); do
  ps -p "$pid" -o comm= | grep -q node && kill "$pid"
done
sleep 1
[ -d node_modules/@anthropic-ai/sdk ] || npm install
while true; do
  echo "Choose the password for the admin account (8+ characters)."
  read -s -p "Password / كلمة المرور: " ADMIN_PASSWORD; echo
  ADMIN_PASSWORD="$ADMIN_PASSWORD" node --disable-warning=ExperimentalWarning server/db/fresh.js && break
done
echo "Done. User: admin   Password: the one you just chose"
exec ./start-mac.command
