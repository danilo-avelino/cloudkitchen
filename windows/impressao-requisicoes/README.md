# Impressão de Requisições (Windows)

Programa de bandeja que imprime cada requisição pendente (e, na central, cada pedido de distribuição) e marca como impressa. Não separa nem entrega.

- `Program.cs`: o programa inteiro.
- O texto do cupom vem pronto de `supabase/functions/request-printer/cupom.js`: mudar o cupom não exige baixar o programa de novo.
- O `.exe` que o site oferece é `public/impressao-requisicoes.exe`. Depois de mudar o código, gere e copie:

```
dotnet build -c Release windows/impressao-requisicoes
cp windows/impressao-requisicoes/bin/Release/net472/ImpressaoRequisicoes.exe public/impressao-requisicoes.exe
```

A versão Debug não se instala e aceita `CK_SITE`, `CK_API`, `CK_DIR` (pasta das configurações) e `CK_PREVIEW` (pasta onde o cupom vira imagem em vez de ir para a impressora).
