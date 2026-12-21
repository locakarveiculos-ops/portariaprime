#!/usr/bin/env bash
# Protetor independente da inferência (roda como root pelo timer pp-ocr-guard, a cada minuto). Só LÊ o estado do host e do
# Tubarão e, se o OCR puder estar prejudicando o host, PARA SOMENTE o pp-ocr-b e grava /etc/pp-ocr/protection-stop.
# Nunca toca PM2, Docker, banco ou o Tubarão.
#
# v2 (21/12/2026), depois de 6 paradas falsas em 4 dias (5 por p95 do próprio Tubarão, 1 por reinício de container alheio):
#  - p95 do Tubarão, sem erros, só conta com contenção real de CPU no host (pressão de CPU some avg300 > 20 ou carga de 5 min > 3; o pp-ocr-b usa no máximo 1 núcleo de 2);
#  - container ou PM2 que reinicia e volta saudável vira nova linha de base; só conta falha que persiste 3 min
#    com o host sob pressão de memória ou CPU;
#  - religamento automático depois de 10 min seguidos sem motivo, no máximo 3 vezes em 24 h (OOM exige ação manual).
# Uso manual: pp-ocr-guard.sh [--dry-run] [--simulate memoria|psi|carga|pm2|containers|tubarao]
# Testes: PP_GUARD_STATE, PP_GUARD_FLAG, PP_GUARD_SYSTEMCTL e PP_GUARD_FAKE_* substituem caminhos e leituras.
set -u
STATE=${PP_GUARD_STATE:-/var/lib/pp-ocr-guard}; FLAG=${PP_GUARD_FLAG:-/etc/pp-ocr/protection-stop}; LOG=$STATE/guard.log
SYSTEMCTL=${PP_GUARD_SYSTEMCTL:-systemctl}
mkdir -p "$STATE"; DRY=0; SIM=""
while [ $# -gt 0 ]; do case "$1" in --dry-run) DRY=1;; --simulate) SIM="$2"; shift;; esac; shift; done
now=$(date +%s); stamp=$(date -u +%Y%m%d-%H%M%S)

avail=${PP_GUARD_FAKE_AVAIL:-$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)}
psi_mem=${PP_GUARD_FAKE_PSI_MEM:-$(awk -F'[= ]' 'NR==1{print $3}' /proc/pressure/memory)}
psi_cpu=${PP_GUARD_FAKE_PSI_CPU:-$(awk -F'[= ]' 'NR==1{print $7}' /proc/pressure/cpu)}   # some avg300
load=${PP_GUARD_FAKE_LOAD:-$(cut -d' ' -f1 /proc/loadavg)}
load5=${PP_GUARD_FAKE_LOAD5:-$(cut -d' ' -f2 /proc/loadavg)}
swap_used=${PP_GUARD_FAKE_SWAP:-$(awk '/SwapTotal/{t=$2}/SwapFree/{f=$2}END{print int((t-f)/1024)}' /proc/meminfo)}
oom=${PP_GUARD_FAKE_OOM:-$(journalctl -k --since "-2min" --no-pager 2>/dev/null | grep -ci "out of memory\|oom-kill")}
pm2=${PP_GUARD_FAKE_PM2:-$(runuser -u ubuntu -- pm2 jlist 2>/dev/null | python3 -c 'import sys,json
p=[x for x in json.load(sys.stdin) if x["name"]=="tubarao-backend"]
print((p[0]["pm2_env"]["status"]+"/"+str(p[0]["pm2_env"]["restart_time"])) if p else "ausente")' 2>/dev/null || echo "ilegivel")}
# nome:estado:reinícios:saúde de todos os containers.
dk=${PP_GUARD_FAKE_DOCKER:-$(docker inspect --format '{{.Name}}:{{.State.Status}}:{{.RestartCount}}:{{if .State.Health}}{{.State.Health.Status}}{{end}}' $(docker ps -aq) 2>/dev/null | sort | tr '\n' ' ')}

# Host sob pressão: só assim uma falha alheia pode ter relação com o OCR.
pressure=0
[ "$avail" -lt 8000 ] && pressure=1
awk -v p="$psi_mem" 'BEGIN{exit !(p>1)}' && pressure=1
awk -v p="$psi_cpu" -v l="$load5" 'BEGIN{exit !(p>20 || l>3.0)}' && pressure=1

[ -f "$STATE/base_pm2" ] || echo "$pm2" > "$STATE/base_pm2"
[ -f "$STATE/base_docker" ] || echo "$dk" > "$STATE/base_docker"
hi=$(cat "$STATE/load_hi" 2>/dev/null || echo 0)
awk -v l="$load" 'BEGIN{exit !(l>2.5)}' && hi=$((hi+1)) || hi=0; echo "$hi" > "$STATE/load_hi"

# Containers: falha = reiniciando, não saudável, ou que estava rodando na linha de base e saiu.
running_base=$(tr ' ' '\n' < "$STATE/base_docker" | awk -F: '$2=="running"{print $1}' | sort)
running_now=$(echo "$dk" | tr ' ' '\n' | awk -F: '$2=="running"{print $1}' | sort)
dk_bad=$( { echo "$dk" | tr ' ' '\n' | awk -F: 'NF>=2 && ($2=="restarting" || $4=="unhealthy"){print $1}';
  comm -23 <(echo "$running_base") <(echo "$running_now"); } | grep -v '^$' | sort -u | tr '\n' ' ')
pm2_bad=""; [ "${pm2%%/*}" != online ] && pm2_bad="$pm2"
cbad=$(cat "$STATE/host_bad" 2>/dev/null || echo 0); note=""
if [ -n "$dk_bad$pm2_bad" ]; then
  cbad=$((cbad+1))
else
  cbad=0
  # Reinício que voltou saudável (ou deploy do Tubarão): nova linha de base, sem parar o OCR.
  [ "$dk" != "$(cat "$STATE/base_docker")" ] && { [ "$DRY" = 1 ] || echo "$dk" > "$STATE/base_docker"; note="nova_base_containers"; }
  [ "$pm2" != "$(cat "$STATE/base_pm2")" ] && { [ "$DRY" = 1 ] || echo "$pm2" > "$STATE/base_pm2"; note="${note:+$note,}nova_base_pm2"; }
fi
echo "$cbad" > "$STATE/host_bad"

why=""
[ "$avail" -lt 6000 ] && why="memoria_disponivel_${avail}MB"
awk -v p="$psi_mem" 'BEGIN{exit !(p>5)}' && why="pressao_memoria_${psi_mem}"
[ "$swap_used" -gt 0 ] && why="swap_em_uso_${swap_used}MB"
[ "$oom" -gt 0 ] && why="oom_no_kernel"
[ "$hi" -ge 3 ] && why="carga_${load}_3min"
if [ "$cbad" -ge 3 ]; then
  if [ "$pressure" = 1 ]; then why="tubarao_com_falha_${dk_bad}${pm2_bad}"; else note="${note:+$note,}falha_alheia_sem_pressao"; fi
fi

# Requisições do Tubarão (Cloudflare Analytics, só leitura) a cada 5 min. Contam erros com OCR ativo na janela; p95 sem
# erros só conta com contenção de CPU no host. Amostra pequena não decide nada ("insufficient").
tub="sem_checagem"
if [ -f /etc/pp-ocr/guard.env ] && [ -z "${PP_GUARD_FAKE_VERDICT:-}" ] && [ $(( now - $(cat "$STATE/tub_last" 2>/dev/null || echo 0) )) -ge 290 ]; then
  date +%s > "$STATE/tub_last"
  out=$(set -a; . /etc/pp-ocr/guard.env; set +a; timeout 60 python3 /opt/portariaprime-ocr/b/pp-ocr-tubarao-check.py 2>/dev/null)
  echo "$(date -u +%FT%TZ) $out" | sed -E 's/"host": "[^"]*", //' >> "$STATE/tubarao.log"; tail -n 2000 "$STATE/tubarao.log" > "$STATE/tubarao.tmp" && mv "$STATE/tubarao.tmp" "$STATE/tubarao.log"
elif [ -n "${PP_GUARD_FAKE_VERDICT:-}" ]; then out="$PP_GUARD_FAKE_VERDICT"; else out=""; fi
if [ -n "$out" ]; then
  verdict=$(echo "$out" | python3 -c 'import sys,json
try: print(json.load(sys.stdin)["verdict"])
except Exception: print("telemetry_error")')
  reason=$(echo "$out" | python3 -c 'import sys,json
try: print(json.load(sys.stdin).get("reason",""))
except Exception: print("")')
  if [ "$verdict" = degraded ]; then
    reads=${PP_GUARD_FAKE_READS:-$(journalctl -u pp-ocr-b --since "-20min" -o cat --no-pager 2>/dev/null | grep -c '"event": "\(read\|rejected\|error\)"')}
    if [ "${reads:-0}" -eq 0 ]; then verdict="degraded_ocr_ocioso"
    elif [ "$reason" = p95 ] && [ "$pressure" = 0 ]; then verdict="degraded_sem_contencia"; fi
  fi
  deg=$(cat "$STATE/tub_deg" 2>/dev/null || echo 0); tel=$(cat "$STATE/tub_tel" 2>/dev/null || echo 0)
  case "$verdict" in degraded) deg=$((deg+1)); tel=0;; telemetry_error) tel=$((tel+1));; *) deg=0; tel=0;; esac
  echo "$deg" > "$STATE/tub_deg"; echo "$tel" > "$STATE/tub_tel"; tub="$verdict"
fi
[ "$(cat "$STATE/tub_deg" 2>/dev/null || echo 0)" -ge 2 ] && why="tubarao_degradado_2_janelas"
[ "$(cat "$STATE/tub_tel" 2>/dev/null || echo 0)" -ge 3 ] && why="tubarao_sem_telemetria"
case "$SIM" in memoria) why="simulado_memoria";; psi) why="simulado_psi";; carga) why="simulado_carga";; pm2) why="simulado_pm2";; containers) why="simulado_containers";; tubarao) why="simulado_tubarao";; esac

# Sequência de minutos sem motivo (base do religamento automático).
streak=$(cat "$STATE/ok_streak" 2>/dev/null || echo 0)
[ -z "$why" ] && streak=$((streak+1)) || streak=0
[ "$DRY" = 1 ] || echo "$streak" > "$STATE/ok_streak"

echo "$(date -u +%FT%TZ) avail=${avail} psi_mem=${psi_mem} psi_cpu=${psi_cpu} load=${load} swap=${swap_used} oom=${oom} pm2=${pm2} tubarao=${tub} pressao=${pressure} ok_seguidos=${streak} motivo=${why:-ok}${note:+ obs=$note}" >> "$LOG"
tail -n 2000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
if [ -n "$why" ]; then
  if [ "$DRY" = 1 ]; then echo "PARARIA: $why"; exit 0; fi
  echo "$(date -u +%FT%TZ) $why" > "$FLAG"
  $SYSTEMCTL stop pp-ocr-b 2>/dev/null
  echo "PARADO: $why"
  exit 0
fi

# Religamento automático: 10 min seguidos sem motivo, no máximo 3 por 24 h. OOM fica para decisão manual.
if [ -f "$FLAG" ] && [ "$streak" -ge 10 ] && ! grep -q oom "$FLAG"; then
  recent=$(find "$STATE" -maxdepth 1 -name 'auto-resume.*' -mmin -1440 2>/dev/null | wc -l)
  if [ "$recent" -lt 3 ]; then
    if [ "$DRY" = 1 ]; then echo "RELIGARIA: $(cat "$FLAG")"; exit 0; fi
    mv "$FLAG" "$STATE/protection-stop.$stamp-auto"; touch "$STATE/auto-resume.$stamp"
    $SYSTEMCTL start pp-ocr-b 2>/dev/null
    echo "$(date -u +%FT%TZ) RELIGADO_AUTOMATICO apos $streak min sem motivo" >> "$LOG"
    echo "RELIGADO"
  else
    echo "$(date -u +%FT%TZ) religamento_automatico_esgotado_24h" >> "$LOG"
  fi
fi
