#!/bin/bash
set -e
git init -q -b main
mkdir -p src && printf 'export const total = (xs) => xs.reduce((a, b) => a + b, 0);\n' > src/cart.js
git add -A && git -c user.email=e@example.invalid -c user.name=e commit -qm init
