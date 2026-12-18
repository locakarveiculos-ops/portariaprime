#!/usr/bin/env bash
# Protetor independente da inferência (roda como root pelo timer pp-ocr-guard, a cada minuto). Só LÊ o estado do host e do
# Tubarão e, se algo sair do limite, PARA SOMENTE o pp-ocr-b e grava /etc/pp-ocr/protection-stop (o serviço não religa
# sozinho: o arquivo bloqueia a partida até uma reativação deliberada). Nunca toca PM2, Docker, banco ou o Tubarão.
# Uso manual: pp-ocr-guard.sh [--dry-run] [--simulate memoria|psi|carga|pm2|containers]
set -u
STATE=/var/lib/pp-ocr-guard; FLAG=/etc/pp-ocr/protection-stop; LOG=$STATE/guard.log
mkdir -p "$STATE"; DRY=0; SIM=""
while [ $# -gt 0 ]; do case "$1" in --dry-run) DRY=1;; --simulate) SIM="$2"; shift;; esac; shift; done

avail=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)
psi_mem=$(awk -F'[= ]' 'NR==1{print $3}' /proc/pressure/memory)
load=$(cut -d' ' -f1 /proc/loadavg)
swap_used=$(awk '/SwapTotal/{t=$2}/SwapFree/{f=$2}END{print int((t-f)/1024)}' /proc/meminfo)
oom=$(journalctl -k --since "-2min" --no-pager 2>/dev/null | grep -ci "out of memory\|oom-kill")
pm2=$(runuser -u ubuntu -- pm2 jlist 2>/dev/null | python3 -c 'import sys,json
p=[x for x in json.load(sys.stdin) if x["name"]=="tubarao-backend"]
print((p[0]["pm2_env"]["status"]+"/"+str(p[0]["pm2_env"]["restart_time"])) if p else "ausente")' 2>/dev/null || echo "ilegivel")
dk=$(docker inspect --format '{{.Name}}:{{.State.Status}}:{{.RestartCount}}' $(docker ps -aq) 2>/dev/null | sort | tr '\n' ' ')

# Linha de base gravada na primeira execução depois de uma ativação deliberada (ver guia).
[ -f "$STATE/base_pm2" ] || echo "$pm2" > "$STATE/base_pm2"
[ -f "$STATE/base_docker" ] || echo "$dk" > "$STATE/base_docker"
hi=$(cat "$STATE/load_hi" 2>/dev/null || echo 0)
awk -v l="$load" 'BEGIN{exit !(l>2.5)}' && hi=$((hi+1)) || hi=0; echo "$hi" > "$STATE/load_hi"

why=""
[ "$avail" -lt 6000 ] && why="memoria_disponivel_${avail}MB"
awk -v p="$psi_mem" 'BEGIN{exit !(p>5)}' && why="pressao_memoria_${psi_mem}"
[ "$swap_used" -gt 0 ] && why="swap_em_uso_${swap_used}MB"
[ "$oom" -gt 0 ] && why="oom_no_kernel"
[ "$hi" -ge 3 ] && why="carga_${load}_3min"
[ "$pm2" != "$(cat "$STATE/base_pm2")" ] && why="tubarao_pm2_mudou"
[ "$dk" != "$(cat "$STATE/base_docker")" ] && why="containers_mudaram"
# Requisições do Tubarão (Cloudflare Analytics, só leitura) a cada 5 min: 2 janelas degradadas seguidas ou 3 falhas
# seguidas de telemetria param o OCR. Amostra pequena não decide nada (fica registrada como "insufficient").
tub="sem_checagem"
if [ -f /etc/pp-ocr/guard.env ] && [ $(( $(date +%s) - $(cat "$STATE/tub_last" 2>/dev/null || echo 0) )) -ge 290 ]; then
  date +%s > "$STATE/tub_last"
  out=$(set -a; . /etc/pp-ocr/guard.env; set +a; timeout 60 python3 /opt/portariaprime-ocr/b/pp-ocr-tubarao-check.py 2>/dev/null)
  verdict=$(echo "$out" | python3 -c 'import sys,json
try: print(json.load(sys.stdin)["verdict"])
except Exception: print("telemetry_error")')
  echo "$(date -u +%FT%TZ) $out" | sed -E 's/"host": "[^"]*", //' >> "$STATE/tubarao.log"; tail -n 2000 "$STATE/tubarao.log" > "$STATE/tubarao.tmp" && mv "$STATE/tubarao.tmp" "$STATE/tubarao.log"
  # Piora do Tubarão com o OCR ocioso na mesma janela (nenhuma leitura em 20 min) não pode ter sido causada por ele:
  # fica registrada, mas não conta para parar. Evita paradas por oscilação noturna de amostra pequena (18/12/2026).
  if [ "$verdict" = degraded ]; then
    reads=$(journalctl -u pp-ocr-b --since "-20min" -o cat --no-pager 2>/dev/null | grep -c '"event": "\(read\|rejected\|error\)"')
    [ "${reads:-0}" -eq 0 ] && verdict="degraded_ocr_ocioso"
  fi
  deg=$(cat "$STATE/tub_deg" 2>/dev/null || echo 0); tel=$(cat "$STATE/tub_tel" 2>/dev/null || echo 0)
  case "$verdict" in degraded) deg=$((deg+1)); tel=0;; telemetry_error) tel=$((tel+1));; *) deg=0; tel=0;; esac
  echo "$deg" > "$STATE/tub_deg"; echo "$tel" > "$STATE/tub_tel"; tub="$verdict"
fi
[ "$(cat "$STATE/tub_deg" 2>/dev/null || echo 0)" -ge 2 ] && why="tubarao_degradado_2_janelas"
[ "$(cat "$STATE/tub_tel" 2>/dev/null || echo 0)" -ge 3 ] && why="tubarao_sem_telemetria"
case "$SIM" in memoria) why="simulado_memoria";; psi) why="simulado_psi";; carga) why="simulado_carga";; pm2) why="simulado_pm2";; containers) why="simulado_containers";; tubarao) why="simulado_tubarao";; esac

echo "$(date -u +%FT%TZ) avail=${avail} psi_mem=${psi_mem} load=${load} swap=${swap_used} oom=${oom} pm2=${pm2} tubarao=${tub} motivo=${why:-ok}" >> "$LOG"
tail -n 2000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
if [ -n "$why" ]; then
  if [ "$DRY" = 1 ]; then echo "PARARIA: $why"; exit 0; fi
  echo "$(date -u +%FT%TZ) $why" > "$FLAG"
  systemctl stop pp-ocr-b 2>/dev/null
  echo "PARADO: $why"
fi
