# Antigravity Sidecar Integration

`cancel_hook.py` is a scoped pre-invocation Hook shipped with Relay.

- It reads Relay's mode-`0600` cancellation registry (`<userData>/antigravity_cancel.json`).
- It terminates **only** the exact cancelled `(conversationId, prompt)` turn.
- For unrelated conversations, missing registry files, or malformed input, it always outputs `{}` so normal Antigravity sessions are unaffected.

Example hook command:

```sh
python3 /Applications/Relay.app/Contents/Resources/integrations/antigravity/cancel_hook.py "$HOME/Library/Application Support/Relay/antigravity_cancel.json"
```
