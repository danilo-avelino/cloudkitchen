-- Foto da nota ou do pedido que veio no lote (bucket privado `bills`, mesma RLS por caminho).
-- Guardada junto do boleto, sem prazo para apagar: o usuário pediu pelo menos um ano.
ALTER TABLE public.bills ADD COLUMN IF NOT EXISTS invoice_file_path text;
COMMENT ON COLUMN public.bills.invoice_file_path IS 'Foto da nota/pedido no bucket bills. Não apagar antes de 1 ano.';
