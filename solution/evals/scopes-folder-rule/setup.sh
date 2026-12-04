#!/bin/bash
set -e
git init -q -b main
mkdir -p packages/api/src packages/web/src
printf 'export const order = () => ({ order_id: 1 });\n' > packages/api/src/orders.js
printf 'export const money = (n) => `$${n}`;\n' > packages/web/src/format.js
git add -A && git -c user.email=e@example.invalid -c user.name=e commit -qm init
