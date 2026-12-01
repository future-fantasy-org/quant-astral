#!/bin/bash
# Stop QuantAstral v3 services by port.
for port in 8000 8101 8102 8103 8104 8105 8106; do
  pids=$(lsof -ti:$port 2>/dev/null)
  if [ -n "$pids" ]; then
    echo "stopping :$port ($pids)"
    kill $pids 2>/dev/null
  fi
done
sleep 1
for port in 8000 8101 8102 8103 8104 8105 8106; do
  pids=$(lsof -ti:$port 2>/dev/null)
  [ -n "$pids" ] && kill -9 $pids 2>/dev/null
done
echo done
