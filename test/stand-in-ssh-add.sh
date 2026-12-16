#!/bin/bash
# Stands in for ssh-add in the stand-in for sbx. Asks no agent.
[ "$BREAK" != ssh-add ] || exit 127
[ "$LEAKS" != agent ] || { echo "256 SHA256:example key (ED25519)"; exit 0; }
[ "$LEAKS" != "empty agent" ] || { echo "The agent has no identities."; exit 1; }
echo "Could not open a connection to your authentication agent." >&2; exit 2
