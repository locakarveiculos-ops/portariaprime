#!/usr/bin/env bash
# Testes do protetor v2 em diretório temporário, com systemctl simulado e leituras falsas. Não toca o serviço real.
set -u
G=${1:-$(dirname "$0")/pp-ocr-guard.sh}; fails=0
new() { T=$(mktemp -d); export PP_GUARD_STATE=$T/state PP_GUARD_FLAG=$T/flag PP_GUARD_SYSTEMCTL="$T/sysctl"
  printf '#!/bin/sh\necho "$@" >> %s/calls\n' "$T" > "$T/sysctl"; chmod +x "$T/sysctl"
  export PP_GUARD_FAKE_AVAIL=9600 PP_GUARD_FAKE_PSI_MEM=0.00 PP_GUARD_FAKE_PSI_CPU=0.5 PP_GUARD_FAKE_LOAD=0.1 PP_GUARD_FAKE_LOAD5=0.1
  export PP_GUARD_FAKE_SWAP=0 PP_GUARD_FAKE_OOM=0 PP_GUARD_FAKE_PM2=online/54 PP_GUARD_FAKE_READS=3
  export PP_GUARD_FAKE_DOCKER="/nanohub:running:0:healthy /pg:running:0: " PP_GUARD_FAKE_VERDICT='{"verdict":"ok"}'; }
run() { bash "$G" "$@" >/dev/null 2>&1; }
calls() { cat "$T/calls" 2>/dev/null | tr '\n' ',' ; }
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FALHA $1: esperado [$3] obtido [$2]"; fails=$((fails+1)); fi; }

new; run; export PP_GUARD_FAKE_DOCKER="/nanohub:running:1:healthy /pg:running:0: "; for i in 1 2 3 4; do run; done
check "container reiniciou e voltou saudável: não para e vira nova base" "$(calls)$( [ -f $PP_GUARD_FLAG ] && echo flag)" ""
check "  linha de base atualizada" "$(grep -c nanohub:running:1 $PP_GUARD_STATE/base_docker)" "1"

new; run; export PP_GUARD_FAKE_DOCKER="/nanohub:running:1:unhealthy /pg:running:0: "; for i in 1 2 3 4; do run; done
check "container doente sem pressão no host: não para" "$(calls)" ""
check "  registrado como falha alheia" "$(grep -c falha_alheia_sem_pressao $PP_GUARD_STATE/guard.log)" "2"

new; run; export PP_GUARD_FAKE_DOCKER="/nanohub:restarting:2: /pg:running:0: " PP_GUARD_FAKE_AVAIL=7000; for i in 1 2 3; do run; done
check "container reiniciando 3 min com memória baixa: para" "$(calls)" "stop pp-ocr-b,"

new; run; export PP_GUARD_FAKE_DOCKER="/pg:running:0: "; export PP_GUARD_FAKE_PSI_CPU=35; for i in 1 2 3; do run; done
check "container que rodava sumiu + CPU contida: para" "$(calls)" "stop pp-ocr-b,"

new; run; export PP_GUARD_FAKE_PM2=online/55; run; run; run
check "deploy do Tubarão (PM2 reiniciou, online): não para" "$(calls)" ""
check "  base do PM2 atualizada" "$(cat $PP_GUARD_STATE/base_pm2)" "online/55"

new; run; export PP_GUARD_FAKE_PM2=errored/56 PP_GUARD_FAKE_LOAD5=3.5; run; run; run
check "PM2 com erro 3 min e carga alta: para" "$(calls)" "stop pp-ocr-b,"

new; export PP_GUARD_FAKE_VERDICT='{"verdict":"degraded","reason":"p95"}'; for i in 1 2 3; do run; done
check "p95 do Tubarão alto com OCR ativo e sem contenção: não para" "$(calls)" ""
check "  registrado degraded_sem_contencia" "$(grep -c degraded_sem_contencia $PP_GUARD_STATE/guard.log)" "3"

new; export PP_GUARD_FAKE_VERDICT='{"verdict":"degraded","reason":"p95"}' PP_GUARD_FAKE_PSI_CPU=30; run; run
check "p95 alto com contenção de CPU, 2 janelas: para" "$(calls)" "stop pp-ocr-b,"

new; export PP_GUARD_FAKE_VERDICT='{"verdict":"degraded","reason":"erros"}'; run; run
check "5xx/52x com OCR ativo, 2 janelas: para" "$(calls)" "stop pp-ocr-b,"

new; export PP_GUARD_FAKE_VERDICT='{"verdict":"degraded","reason":"erros"}' PP_GUARD_FAKE_READS=0; run; run
check "erros com OCR ocioso: não para" "$(calls)" ""

new; export PP_GUARD_FAKE_AVAIL=5000; run
check "memória abaixo de 6 GB: para na hora" "$(calls)" "stop pp-ocr-b,"

new; echo "2026-12-21T03:30:01Z containers_mudaram" > $PP_GUARD_FLAG; for i in $(seq 1 9); do run; done
check "parada antiga: 9 min sem motivo ainda não religa" "$(calls)" ""
run
check "  no 10º minuto religa sozinho" "$(calls)" "start pp-ocr-b,"
check "  bandeira arquivada" "$( [ -f $PP_GUARD_FLAG ] && echo presente || echo arquivada)" "arquivada"

new; for n in 1 2 3; do touch $PP_GUARD_STATE/auto-resume.t$n 2>/dev/null || { mkdir -p $PP_GUARD_STATE; touch $PP_GUARD_STATE/auto-resume.t$n; }; done
echo "x tubarao_degradado_2_janelas" > $PP_GUARD_FLAG; for i in $(seq 1 12); do run; done
check "4º religamento em 24 h: não religa (exige decisão)" "$(calls)" ""

new; echo "x oom_no_kernel" > $PP_GUARD_FLAG; for i in $(seq 1 12); do run; done
check "parada por OOM: não religa sozinho" "$(calls)" ""

new; export PP_GUARD_FAKE_AVAIL=5000; bash "$G" --dry-run >/dev/null 2>&1
check "dry-run não para nem grava bandeira" "$(calls)$( [ -f $PP_GUARD_FLAG ] && echo flag)" ""

new; bash "$G" --simulate containers >/dev/null 2>&1
check "simulação de containers ainda para (teste do caminho de parada)" "$(calls)" "stop pp-ocr-b,"

echo "falhas=$fails"; exit $fails
