-- Comprovante de pagamento do boleto (bucket privado `bills`, mesma RLS por caminho).
-- Gravação pela policy bills_update: só quem tem acesso ao Financeiro.
ALTER TABLE public.bills ADD COLUMN IF NOT EXISTS receipt_file_path text;
COMMENT ON COLUMN public.bills.receipt_file_path IS 'Comprovante de pagamento no bucket bills. Não apagar antes de 1 ano.';
