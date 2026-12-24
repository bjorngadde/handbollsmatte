#!/usr/bin/env python3
"""Run a Python file inside the running Blender (Windows) through the MCP for Blender add-on socket.

    python3 tools/keeper/bl.py <script.py> [character] [KEY=VALUE ...]   # runs script with KEEPER_CHAR etc. set
    python3 tools/keeper/bl.py -c "<code>"

The add-on must be enabled and its server started in Blender (sidebar N > MCP for Blender). It listens on
localhost:9876 and executes whatever it is sent, so only ever point this at your own Blender.
"""
import json, socket, sys

def run(code: str, timeout=900):
    s = socket.create_connection(('127.0.0.1', 9876), timeout=10)
    s.sendall(json.dumps({'type': 'execute_code', 'params': {'code': code}}).encode())
    s.settimeout(timeout)
    data = b''
    while True:
        chunk = s.recv(1 << 20)
        if not chunk: break
        data += chunk
        try: return json.loads(data)
        except ValueError: pass
    return json.loads(data)

if __name__ == '__main__':
    if sys.argv[1] == '-c':
        code = sys.argv[2]
    else:
        env = {'KEEPER_CHAR': sys.argv[2]} if len(sys.argv) > 2 and '=' not in sys.argv[2] else {}
        env.update(a.split('=', 1) for a in sys.argv[2:] if '=' in a)
        code = ''.join(f'import os; os.environ[{k!r}] = {v!r}\n' for k, v in env.items()) + open(sys.argv[1]).read()
    r = run(code)
    res = r.get('result')
    out = res.get('result', res) if isinstance(res, dict) else res
    print(out if r.get('status') == 'success' else json.dumps(r, indent=1)[:4000])
    sys.exit(0 if r.get('status') == 'success' else 1)
