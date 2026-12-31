# Roadmap

## Cardápio digital: confirmar o telefone pelo WhatsApp

**Situação:** adiado em 26/12/2026. Ainda não há número de telefone ligado ao sistema.

**Hoje:** o cliente digita o telefone e ninguém confirma se é dele. O limite é de 3 pedidos por telefone a cada 10 minutos.

**Como deve funcionar:** o cliente manda a mensagem, em vez de receber um código.

1. O cliente digita o telefone e toca em "Confirmar pelo WhatsApp".
2. O WhatsApp abre com uma mensagem pronta para a loja, com um código do pedido de confirmação.
3. O cliente envia. O sistema recebe a mensagem, compara o número de quem enviou com o digitado e libera o cardápio.

A confirmação vale para o aparelho: é feita uma vez e fica salva no navegador.

**Depende de:**

- Um número da loja ligado à API oficial do WhatsApp (Meta). O módulo de CRM foi removido em 2026-12-30, mas o estudo dessa ligação continua em [PRD-CRM-WHATSAPP.md](PRD-CRM-WHATSAPP.md).
- Conferir com a Meta se receber mensagem do cliente continua sem cobrança.

**Quando retomar:** se aparecerem pedidos falsos de retirada, ou antes de liberar a entrega.
