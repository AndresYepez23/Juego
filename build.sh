#!/bin/sh
set -eu
mkdir -p dist/assets
cp gatitos_vs_miquitos_actualizado.html dist/index.html
cp assets/arena.css assets/arena.js assets/gatita.svg assets/miquito.svg assets/laboratorio.webp dist/assets/
