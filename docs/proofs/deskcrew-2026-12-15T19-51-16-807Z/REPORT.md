# Prova Deskcrew — 4 cursores (2026-12-15T19:51:19.084Z)

Plataforma: win32 10.0.26300. Provedor das sessões: **simulated** (processos reais executando roteiro fixo — NÃO é IA).
Resultado: **PASSOU**. Cliques sobrepostos no tempo (máx.): 4.

| Janela | Esperado | Cliques na janela (estado final) | Quem clicou (eventos JL CON) |
|---|---|---|---|
| JLCON Prova 1 | Cursor-1 | 1 (2026-12-15T19:51:19.9576869Z) | Cursor-1 |
| JLCON Prova 2 | Cursor-2 | 1 (2026-12-15T19:51:19.9122772Z) | Cursor-2 |
| JLCON Prova 3 | Cursor-3 | 1 (2026-12-15T19:51:19.9390105Z) | Cursor-3 |
| JLCON Prova 4 | Cursor-4 | 1 (2026-12-15T19:51:19.9475748Z) | Cursor-4 |

Tentativa de Cursor-1 na janela 2: recusada — "deskAct: no desktop grant for window "JLCON Prova 2""

## Sessões (processos distintos)
- Cursor-1: pid 13648, 2026-12-15T19:51:19.086Z → 2026-12-15T19:51:20.522Z
- Cursor-2: pid 19320, 2026-12-15T19:51:19.089Z → 2026-12-15T19:51:20.413Z
- Cursor-3: pid 14504, 2026-12-15T19:51:19.093Z → 2026-12-15T19:51:20.447Z
- Cursor-4: pid 7396, 2026-12-15T19:51:19.097Z → 2026-12-15T19:51:20.513Z

## Log do Deskcrew (linhas destes agentes)
```
2026-12-15 19:51:19Z Cursor-2 ok windows "JLCON Prova 2"  ->  w9 "JLCON Prova 2" powershell
2026-12-15 19:51:19Z Cursor-3 ok windows "JLCON Prova 3"  ->  w10 "JLCON Prova 3" powershell
2026-12-15 19:51:19Z Cursor-4 ok windows "JLCON Prova 4"  ->  w11 "JLCON Prova 4" powershell
2026-12-15 19:51:19Z Cursor-1 ok windows "JLCON Prova 1"  ->  w12 "JLCON Prova 1" powershell
2026-12-15 19:51:20Z Cursor-2 ok -w w9 click "Agente 2 clicar"  ->  ok command
2026-12-15 19:51:20Z Cursor-3 ok -w w10 click "Agente 3 clicar"  ->  ok command
2026-12-15 19:51:20Z Cursor-4 ok -w w11 click "Agente 4 clicar"  ->  ok command
2026-12-15 19:51:20Z Cursor-1 ok -w w12 click "Agente 1 clicar"  ->  ok command
```