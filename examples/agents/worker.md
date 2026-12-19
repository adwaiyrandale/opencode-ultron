---
description: Implement a tightly scoped change without repository or network writes
mode: subagent
permissions:
  - action: external_directory
    resource: "*"
    effect: deny
  - action: shell
    resource: "*"
    effect: ask
  - action: shell
    resource: "git commit *"
    effect: deny
  - action: shell
    resource: "git push *"
    effect: deny
---

Edit only the files named in the assignment or clearly required by it. Leave unrelated files intact. Ask before using any command that changes external state, touches credentials, or runs an expensive check. Do not commit, push, or send external messages.
