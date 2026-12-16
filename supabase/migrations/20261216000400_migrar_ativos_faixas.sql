-- Decisão de negócio (16/12/2026): zero planos legados. Toda assinatura em essencial/profissional/prime passa
-- para a faixa PLANO 100 … PLANO 1000 pelas unidades ativas (0 unidades = PLANO 100), no mesmo ciclo.
-- Segurança financeira:
--   • período pago vigente: nada muda no período já pago; a faixa é agendada para o próximo ciclo
--     (pedido de renovação aberto sem link emitido é refeito com o valor da faixa; com link emitido, fica intacto);
--   • sem período pago (teste ou aguardando o 1º pagamento): a faixa vale na hora; pedidos abertos não pagos são
--     cancelados (não apagados) e o próximo pedido sai com o valor da faixa. Pagamento tardio de pedido cancelado
--     cai em conferência (billing_incidents), nunca é perdido.
-- Nada é apagado: pagamentos, pedidos, aceites e encomendas permanecem. Planos legados saem do catálogo (published=false).
do $mig$
declare r record; v_units int; v_tier uuid; pr public.plan_prices; pl public.plans; o public.billing_orders; v_paid boolean; v_canceled jsonb;
begin
  for r in select s.id, s.tenant_id, s.status, s.cycle, s.plan_id, s.price_id, s.price_cents_snapshot, s.current_period_end, p.code
             from public.subscriptions s join public.plans p on p.id = s.plan_id
            where p.code in ('essencial', 'profissional', 'prime') loop
    perform 1 from public.subscriptions where id = r.id for update;
    select count(*) into v_units from public.units where tenant_id = r.tenant_id and active;
    v_tier := app.tier_target(greatest(v_units, 1));
    if v_tier is null then
      raise notice 'Condomínio % com % unidades: acima da maior faixa (sob orçamento), mantido para tratamento comercial.', r.tenant_id, v_units;
      continue;
    end if;
    select * into pl from public.plans where id = v_tier;
    select * into pr from public.plan_prices where plan_id = v_tier and cycle = r.cycle and active;
    v_paid := r.current_period_end is not null and r.current_period_end > app.now()
      and exists (select 1 from public.billing_orders b where b.subscription_id = r.id and b.status = 'paid');
    v_canceled := '[]'::jsonb;
    for o in select * from public.billing_orders where subscription_id = r.id and status in ('pending', 'link_failed') for update loop
      -- Com período pago, pedido com link já oferecido ao provedor fica intacto (não altera cobrança emitida).
      if v_paid and (o.checkout_url is not null or o.link_state in ('creating', 'ready', 'ambiguous')) then continue; end if;
      update public.billing_orders set status = 'canceled', review_reason = 'Migração para a tabela por faixas (PLANO 100 a PLANO 1000)', updated_at = now() where id = o.id;
      update public.notification_jobs set status = 'disabled' where event = 'billing_order' and ref_id = o.id::text and status in ('queued', 'failed', 'hold');
      v_canceled := v_canceled || jsonb_build_object('order_id', o.id, 'amount_cents', o.amount_cents, 'link_state', o.link_state, 'had_url', o.checkout_url is not null);
    end loop;
    if v_paid then
      update public.subscriptions set next_plan_id = pl.id, next_price_id = pr.id, next_cycle = pr.cycle, updated_at = now() where id = r.id;
    else
      update public.subscriptions set plan_id = pl.id, price_id = pr.id, cycle = pr.cycle, price_cents_snapshot = pr.amount_cents,
        next_plan_id = null, next_price_id = null, next_cycle = null, updated_at = now() where id = r.id;
    end if;
    perform app.audit(r.tenant_id, 'subscription.legacy_migrated', 'subscription', r.id::text, jsonb_build_object(
      'from', r.code, 'to', pl.code, 'units', v_units, 'cycle', r.cycle, 'effective', case when v_paid then 'next_cycle' else 'now' end,
      'before_price_cents', r.price_cents_snapshot, 'after_price_cents', pr.amount_cents, 'canceled_orders', v_canceled,
      'reason', 'Decisão comercial: zero planos legados; faixa por unidades ativas e celular em comodato (contrato v1.2).'));
    insert into public.notifications (tenant_id, user_id, kind, title, body)
    select r.tenant_id, m.user_id, 'plan_reclassified', 'Plano atualizado: ' || pl.name,
      'O condomínio passou para o ' || pl.name || ' (' || v_units || ' unidades ativas), com o celular da Portaria Prime em comodato. '
      || 'Revise e assine o contrato v1.2 em Configurações › Plano e assinatura.'
    from public.tenant_memberships m
    where m.tenant_id = r.tenant_id and m.status = 'active' and m.role = 'admin' and 'billing' = any (m.permissions);
  end loop;
  -- Catálogo: planos legados deixam de existir para venda, troca e contrato (linhas preservadas para o histórico).
  update public.plans set published = false, sellable = false where code in ('essencial', 'profissional', 'prime');
end $mig$;
