# 0037 — A node's execution mode is authorized on the device

Date: 2027-01-01
Status: accepted for Bangent Node 0.2 and later.
Amends: [0036](0036-personal-computer.md) (command execution, not the project workspace or Compose).

## Context

A container gives the owner isolation but also hides the tools and operating system they paired the device to use. The Worker needs a job it can reconnect to, not a specific container engine.

## Decision

New pairings offer host execution after explicit local confirmation for that Worker. Store the choice with the local pairing. Older pairings and jobs without a mode mean Docker. A Worker may display the mode but cannot switch it, and a missing engine never triggers a fallback to host. The same job journal, workspace lease and publication rules apply to both modes. Recover a host job through its independent supervisor, never by starting the command again or signalling a recorded PID.

## Consequences

Host jobs have the account's permissions, including outside the checkout. Selecting an existing directory gives it a convenient name, not an access boundary. Changes there are immediate and cannot be rolled back by stopping a job. Choose Docker or a separate account or VM if that authority is inappropriate. The [node guide](../node.md) describes both modes.
