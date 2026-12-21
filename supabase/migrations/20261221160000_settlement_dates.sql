-- Mantém os registros existentes, a versão de concorrência e as políticas por centro.
-- nextDueDate é opcional: o vencimento original da ocorrência continua em entries.date.
create or replace function public.guard_entry_settlements() returns trigger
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
  changed_index integer;
begin
  if tg_op = 'UPDATE' then
    previous := old.settlements;
    revision := old.settlement_version;
    if previous <> '[]' and (new.amount <> old.amount or new.kind <> old.kind) then
      raise exception 'Reverta as baixas antes de alterar o valor original ou o tipo.';
    end if;
  end if;

  if new.settlements <> previous then
    if new.settlement_version <> revision + 1 or jsonb_typeof(new.settlements) <> 'array' then
      raise exception 'O histórico de baixas mudou. Confira as baixas antes de continuar.';
    end if;
    if jsonb_array_length(previous) = jsonb_array_length(new.settlements) then
      -- Correção pontual, sem reordenar, apagar ou trocar o valor de uma baixa.
      select min(i) into changed_index
        from generate_series(0, jsonb_array_length(previous)-1) i
        where previous->i <> new.settlements->i
        having count(*) = 1;
      if changed_index is null or
         ((previous->changed_index) - array['date','nextDueDate']) <>
         ((new.settlements->changed_index) - array['date','nextDueDate']) then
        raise exception 'Só é possível corrigir as datas de uma baixa por vez.';
      end if;
      if (previous->changed_index->'nextDueDate') is distinct from
         (new.settlements->changed_index->'nextDueDate') and
         (old.status <> 'previsto' or changed_index <> jsonb_array_length(previous)-1) then
        raise exception 'Só é possível reagendar o saldo em aberto da última baixa.';
      end if;
    elsif not ((jsonb_array_length(new.settlements) > 0 and new.settlements - (-1) = previous)
               or exists (select 1 from generate_series(0, jsonb_array_length(previous)-1) i
                          where previous - i = new.settlements)) then
      raise exception 'O histórico de baixas mudou. Confira as baixas antes de continuar.';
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
    if p ? 'nextDueDate' and (
      jsonb_typeof(p->'nextDueDate') = 'string' and
      (p->>'nextDueDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and
      (p->>'nextDueDate')::date >= (p->>'date')::date and principal < total
    ) is not true then
      raise exception 'Vencimento do saldo inválido.';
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
    raise exception 'O histórico não corresponde à situação do lançamento. Reabra o FinCore e confira as baixas antes de salvar.';
  end if;
  return new;
end $$;
