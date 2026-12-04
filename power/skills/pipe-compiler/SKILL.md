---
name: pipe-compiler
description: Compile a HEXPIPES pipe into a zero-dependency standalone MCP server with compile_pipe_to_mcp, write the files, and register the server in .kiro/settings/mcp.json.
---

# Compile a pipe into a standalone MCP server

Use this skill when the user wants a HEXPIPES pipe available as its own MCP tool, for example "turn incident-log-autopsy into an MCP server" or "ship the triage pipe to my team".

## Steps

1. **Pick the pipe.** Call `list_pipes` if the user did not give an exact id. Pipe ids are file names in `packages/mcp-server/pipes` without `.hexpipe.json`.

2. **Check it.** Call `validate_pipe` with `{ "id": "<pipe-id>" }`. If `valid` is `false`, report the `errors` and stop. `compile_pipe_to_mcp` refuses invalid graphs.

3. **Compile.** Call `compile_pipe_to_mcp` with `{ "id": "<pipe-id>" }`. The result contains:
   - `toolName`: the MCP tool name (the pipe id with characters outside `[A-Za-z0-9_]` replaced by `_`).
   - `inputSchema`: the JSON Schema derived from the pipe's param nodes.
   - `files`: the export bundle, in this order:

     | `path` | Purpose |
     | --- | --- |
     | `<pipe-id>-mcp.mjs` | The standalone server. Uses only Node.js built-ins; needs Node 18+ and no `npm install` |
     | `<pipe-id>.hexpipe.json` | The pipe definition, loadable in the HEXPIPES Studio |
     | `.kiro/settings/mcp.json` | Registration snippet |
     | `power/POWER.md` | Power description with a parameter table |
     | `power/mcp.json` | Power registration, same command as the snippet |

4. **Write the server.** Write `files[0].contents` verbatim to `<pipe-id>-mcp.mjs` in the workspace root. Do not reformat or edit it: the embedded runner must stay byte-identical to the engine for output parity.

5. **Register it.** Merge the snippet into `.kiro/settings/mcp.json`. Keep every existing entry under `mcpServers` and add only the new key:

   ```json
   {
     "mcpServers": {
       "<pipe-id>": {
         "command": "node",
         "args": ["<pipe-id>-mcp.mjs"]
       }
     }
   }
   ```

   If the user asked for a Power instead, write `power/POWER.md` and `power/mcp.json` into a new folder named after the pipe id.

6. **Smoke test.** Run the server once with a `tools/list` request and check that the reply names `toolName`:

   ```sh
   echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | node <pipe-id>-mcp.mjs
   ```

   stdout carries only JSON-RPC lines; the startup message goes to stderr.

7. **Confirm parity (optional).** Call `run_pipe` with some parameters, call the new tool with the same arguments, and compare the two outputs. They are identical because both run the same runner source.

## Notes

- Tool arguments must match `inputSchema`. The standalone server rejects unknown argument names and values of the wrong type or outside an `enum` with `isError: true`.
- Recompiling an unchanged pipe produces byte-identical files, so a diff of the bundle shows exactly what changed in the pipe.
