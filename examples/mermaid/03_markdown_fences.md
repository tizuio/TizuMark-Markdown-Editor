# Mermaid syntax test

```mermaid
sequenceDiagram
    participant M as Master
    participant S as Slave
    M->>S: PDO
    S-->>M: WKC
```

```flowchart
flowchart LR
    A@{ shape: stadium, label: "Start" } --> B{"Ready?"}
    B -->|Yes| C["Send"]
```

```mmd
flowchart TD
    X --> Y
```

```flowchart
LR
A["Input"] --> B["Control"]
```

```flowchart
A --> B
B --> C
```
