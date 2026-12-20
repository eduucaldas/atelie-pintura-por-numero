# Ateliê Pintura por Número

Aplicativo web **100% no navegador** (sem servidor e sem custos de nuvem) para transformar qualquer foto em um **PDF A3 pronto para imprimir** com:

1. **Página 1 — Tela Numerada em Vetor (A3):** contornos suaves em curvas vetorizadas e números centralizados no ponto mais amplo de cada região.
2. **Página 2 — Guia de Cores & Receitas de Mistura:** receitas passo a passo em partes usando apenas **8 tubos básicos de tinta acrílica/guache**, calculadas por modelo físico subtrativo Kubelka-Munk.
3. **Página 3 — Gabarito Colorido (A3):** referência colorida em tamanho real com números de conferência.

## Privacidade & Uso Offline

- Todo o processamento (segmentação em CIELAB, limpeza de micro-regiões, vetorização, cálculo de receitas e montagem do PDF) acontece localmente em um Web Worker no próprio celular, tablet ou computador.
- As fotos nunca são enviadas para nenhum servidor.
- Suporta instalação na tela inicial (PWA) e funciona mesmo sem internet após o primeiro acesso.

## Desenvolvimento

```bash
bun install
bun run build
```

O comando `bun run build` recompila `src/worker.js` em `worker.bundle.js` para publicação estática direta no GitHub Pages.
