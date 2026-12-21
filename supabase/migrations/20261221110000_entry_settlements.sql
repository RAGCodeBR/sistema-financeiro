-- Histórico no próprio título: a baixa e o saldo mudam na mesma transação,
-- com as políticas de leitura e escrita já existentes em public.entries.
alter table public.entries
  add column settlements jsonb not null default '[]'::jsonb,
  add column settlement_version integer not null default 0;

create function public.guard_entry_settlements() returns trigger
language plpgsql set search_path = '' as $$
declare
  p jsonb;
  paid bigint;
  adjustment bigint;
  total bigint;
  principal bigint := 0;
  interest bigint := 0;
  rebate bigint := 0;
  latest date;
  previous jsonb := '[]'::jsonb;
  revision integer := 0;
begin
  if tg_op = 'UPDATE' then
    previous := old.settlements;
    revision := old.settlement_version;
    if previous <> '[]' and (new.amount <> old.amount or new.kind <> old.kind) then
      raise exception 'Reverta as baixas antes de alterar o valor original ou o tipo.';
    end if;
  end if;

  if new.settlements <> previous then
    -- Aceita somente uma inclusão no fim ou a reversão de uma baixa existente.
    if new.settlement_version <> revision + 1 or
       (jsonb_typeof(new.settlements) <> 'array') or
       not ((new.settlements - (-1) = previous and jsonb_array_length(new.settlements) > 0)
            or exists (select 1 from generate_series(0, jsonb_array_length(previous)-1) i
                       where previous - i = new.settlements)) then
      raise exception 'O histórico de baixas mudou. Atualize a página.';
    end if;
    if tg_op = 'UPDATE' and previous = '[]' and old.status <> 'previsto' then
      raise exception 'Este lançamento já foi quitado.';
    end if;
  elsif new.settlement_version <> revision then
    raise exception 'A versão do lançamento mudou. Atualize a página.';
  end if;
  if previous = '[]' and new.settlements = '[]' then return new; end if;
  total := round(new.amount * 100);
  for p in select value from jsonb_array_elements(new.settlements) loop
    if (jsonb_typeof(p->'cents') = 'number' and (p->>'cents') ~ '^[1-9][0-9]*$'
        and jsonb_typeof(p->'adjustment') = 'number' and (p->>'adjustment') ~ '^-?[0-9]+$'
        and (p->>'date') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        and (p->>'date')::date <= (now() at time zone 'America/Sao_Paulo')::date
        and (p->>'id')::uuid is not null) is not true then
      raise exception 'Valor ou data de baixa inválidos.';
    end if;
    paid := (p->>'cents')::bigint;
    adjustment := (p->>'adjustment')::bigint;
    principal := principal + paid - adjustment;
    if paid <= adjustment or principal > total or
       (adjustment <> 0 and new.kind <> 'despesa') then
      raise exception 'A baixa não corresponde ao saldo em aberto.';
    end if;
    latest := greatest(latest, (p->>'date')::date);
    interest := interest + greatest(adjustment, 0);
    rebate := rebate + greatest(-adjustment, 0);
  end loop;
  if (select count(distinct (item->>'id')::uuid) from jsonb_array_elements(new.settlements) item)
        <> jsonb_array_length(new.settlements)
     or (new.status = 'realizado') is distinct from (principal = total)
     or new.paid_date is distinct from (case when principal = total then latest end)
     or coalesce(new.juros,0)*100 <> interest or coalesce(new.discount,0)*100 <> rebate then
    raise exception 'O histórico não corresponde à situação do lançamento. Atualize a página.';
  end if;
  return new;
end $$;
-- AFTER distingue o INSERT efetivo de um ON CONFLICT DO UPDATE.
create trigger guard_entry_settlements after insert or update on public.entries
for each row execute function public.guard_entry_settlements();

-- Encerrar uma série exclui previstos a partir do corte. Não descartar um
-- pagamento real junto com a previsão: o operador deve resolver o saldo antes.
create function public.protect_partial_series_stop() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.entry_series_stops
             where series_id = old.series_id and stop_date <= old.date) then
    raise exception 'Há baixas parciais nesse intervalo. Quite ou reverta essas baixas antes de encerrar a série.';
  end if;
  return old;
end $$;
create trigger protect_partial_series_stop before delete on public.entries
for each row when (old.series_id is not null and old.status = 'previsto' and old.settlements <> '[]'::jsonb)
execute function public.protect_partial_series_stop();
