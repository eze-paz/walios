#!/bin/sh
# sandpie host commands for the walios shell (seeded by sandpie-worker.js _waliosBlobs).
#   websearch [-n N] WORDS...         search the web: ranked results (title, URL, snippet)
#   sandpie folder TARGET "REASON"    ask the user to move this conversation to another project folder
#   sandpie projects                  list the project folders (names sandpie folder takes)
#   look FILE [--page N] [--region x0,y0,x1,y1] [--grid]   see a picture, PDF page, HTML or Markdown page
#   page [FILE] click SEL | fill SEL TEXT | press KEY | wait SEL | eval JS | shot ...   test a web page
#   office read|replace|insert|set|uno|save FILE ...   edit an Office document in the live LibreOffice editor
# Each is one plain-JSON request on /dev/hostcall, answered by the matching sandpie tool's handler
# (web_search, change_folder); the reply text comes back base64.
prog=${1:-}; [ $# -gt 0 ] && shift
esc() { printf "%s" "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr '\n\t' '  '; }
hostcall() {   # OP ARGS_JSON MAX_TENTHS (0 = wait for the user, no limit)
  [ -e /dev/hostcall ] && exec 3<>/dev/hostcall || { echo "$prog: no /dev/hostcall (not running under sandpie)" >&2; exit 1; }
  id=$$
  printf '{"t":"call","id":%s,"op":"%s","plain":1,"args":%s}\n' "$id" "$1" "$2" >&3
  reply=""; n=0; max=$3
  while [ "$max" -eq 0 ] || [ $n -lt "$max" ]; do
    if IFS= read -r line <&3; then case "$line" in *'"id":'"$id"[,\}]*) reply=$line; break;; esac
    else usleep 100000 2>/dev/null || sleep 1; fi
    n=$((n+1))
  done
  exec 3>&-
  case "$reply" in
    "") echo "$prog: no reply from sandpie" >&2; exit 1;;
    *'"ok_call":true'*) printf "%s" "$reply" | sed -n 's/.*"b64":"\([^"]*\)".*/\1/p' | base64 -d
      case "$reply" in *'"fail":1'*) exit 1;; esac ;;
    *) err=$(printf "%s" "$reply" | sed -n 's/.*"error":"\([^"]*\)".*/\1/p'); echo "$prog: ${err:-failed}" >&2; exit 1;;
  esac
}
case "$prog" in
  websearch)
    n=""
    if [ "${1:-}" = "-n" ]; then n=${2:-}; shift 2 2>/dev/null || shift; fi
    [ $# -ge 1 ] || { echo "usage: websearch [-n N] WORDS..." >&2; exit 2; }
    hostcall web "$(printf '{"q":"%s","n":"%s"}' "$(esc "$*")" "$(esc "$n")")" 900 ;;
  look)
    usage_look() { cat >&2 <<'U'
usage: look FILE [--page N|--pages 1-3] [--region x0,y0,x1,y1] [--grid] [--width PX] [--full]
  Shows you FILE as an image, attached to this run's result (this turn only; run look again later).
  images (png jpg webp heic...), PDF pages, HTML pages, Markdown.
  --region  zoom into part of a PDF page or image: fractions of the page, origin top-left
  --grid    label the page in tenths, to pick a region
  --width   HTML viewport width (e.g. 375 for mobile)   --full  whole page / every PDF page
U
      exit 2; }
    f=""; pages=""; region=""; grid=""; width=""; full=""
    while [ $# -gt 0 ]; do
      case "$1" in
        --page|--pages|-p) pages=${2:-}; shift 2 || usage_look ;;
        --page=*|--pages=*) pages=${1#*=}; shift ;;
        --region|-r) region=${2:-}; shift 2 || usage_look ;;
        --region=*) region=${1#*=}; shift ;;
        --grid|-g) grid=1; shift ;;
        --width|-w) width=${2:-}; shift 2 || usage_look ;;
        --width=*) width=${1#*=}; shift ;;
        --full) full=1; shift ;;
        -h|--help) usage_look ;;
        -*) echo "look: unknown option $1" >&2; usage_look ;;
        *) [ -z "$f" ] || { echo "look: one file per call (run look again for another)" >&2; exit 2; }; f=$1; shift ;;
      esac
    done
    [ -n "$f" ] || usage_look
    case "$f" in /*) ;; *) f="$PWD/$f" ;; esac
    [ -e "$f" ] || { echo "look: no such file: $f" >&2; exit 1; }
    hostcall look "$(printf '{"path":"%s","pages":"%s","region":"%s","grid":"%s","width":"%s","full":"%s"}' "$(esc "$f")" "$(esc "$pages")" "$(esc "$region")" "$grid" "$(esc "$width")" "$full")" 1200 ;;
  page)
    usage_page() { cat >&2 <<'U'
usage: page [--width PX] [--height PX] [FILE] STEP...
  Opens FILE (an HTML page) in a real browser and runs the steps in order, like Playwright;
  the page stays open for later page commands this turn (later turns reopen the last FILE).
  Every call reports console errors, uncaught exceptions and failed requests.
  steps:  click SEL | fill SEL TEXT | press KEY | wait SEL | gone SEL | eval JS | shot | shotfull | close
  SEL is CSS ('#add', 'li:nth-child(2)') or text=Añadir. eval returns the value as JSON.
  shot attaches a screenshot to this run's result (you see it this turn).
  e.g.  page todo.html fill '#new' 'Leche' press Enter eval "document.querySelectorAll('li').length" shot
U
      exit 2; }
    steps=""; width=""; height=""; pth=""
    add() { steps="$steps${steps:+,}$1"; }
    q() { printf '"%s"' "$(esc "$1")"; }
    while [ $# -gt 0 ]; do
      case "$1" in
        --width) width=${2:-}; shift 2 || usage_page ;;
        --height) height=${2:-}; shift 2 || usage_page ;;
        -h|--help) usage_page ;;
        goto|open) [ $# -ge 2 ] || usage_page; f=$2; case "$f" in /*|http://*|https://*) ;; *) f="$PWD/$f" ;; esac; pth=$f; add "{\"action\":\"goto\",\"path\":$(q "$f")${width:+,\"width\":$width}${height:+,\"height\":$height}}"; shift 2 ;;
        click) [ $# -ge 2 ] || usage_page; add "{\"action\":\"click\",\"selector\":$(q "$2")}"; shift 2 ;;
        dblclick) [ $# -ge 2 ] || usage_page; add "{\"action\":\"click\",\"selector\":$(q "$2"),\"count\":2}"; shift 2 ;;
        fill) [ $# -ge 3 ] || usage_page; add "{\"action\":\"fill\",\"selector\":$(q "$2"),\"text\":$(q "$3")}"; shift 3 ;;
        press) [ $# -ge 2 ] || usage_page; add "{\"action\":\"press\",\"key\":$(q "$2")}"; shift 2 ;;
        wait) [ $# -ge 2 ] || usage_page; add "{\"action\":\"wait_for\",\"selector\":$(q "$2")}"; shift 2 ;;
        gone) [ $# -ge 2 ] || usage_page; add "{\"action\":\"wait_for\",\"selector\":$(q "$2"),\"state\":\"hidden\"}"; shift 2 ;;
        eval|js) [ $# -ge 2 ] || usage_page; add "{\"action\":\"evaluate\",\"js\":$(q "$2")}"; shift 2 ;;
        shot|screenshot) add '{"action":"screenshot"}'; shift ;;
        shotfull) add '{"action":"screenshot","full_page":true}'; shift ;;
        close) add '{"action":"close"}'; shift ;;
        -*) echo "page: unknown option $1" >&2; usage_page ;;
        *) [ -z "$steps" ] || { echo "page: unknown step '$1' (click fill press wait gone eval shot shotfull close goto)" >&2; exit 2; }
           f=$1; case "$f" in /*|http://*|https://*) ;; *) f="$PWD/$f" ;; esac
           case "$f" in http*) ;; *) [ -e "$f" ] || { echo "page: no such file: $f" >&2; exit 1; } ;; esac
           pth=$f; add "{\"action\":\"goto\",\"path\":$(q "$f")${width:+,\"width\":$width}${height:+,\"height\":$height}}"; shift ;;
      esac
    done
    [ -n "$steps" ] || usage_page
    hostcall page "{\"steps\":[$steps]}" 1800 ;;
  office)
    usage_office() { cat >&2 <<'U'
usage: office ACTION FILE [ARGS] [OPTIONS]      a real LibreOffice editor (the user sees it next to the chat)
  office open FILE                       show it (a new path = a new blank document); prints an outline
  office read FILE [--sheet S] [--max N] numbered paragraphs + tables / every sheet's cells (=formula -> value) / slides
  office replace FILE FIND REPL [--regex] [--case]
  office insert FILE TEXT [--after N | --start]     one paragraph per line of TEXT (default: at the end)
  office set FILE CELL=VALUE... [--sheet S]          e.g. A1=Total B7='=SUM(B2:B6)'; prints each computed value
  office uno FILE .uno:CMD [--select TEXT|RANGE] [--args JSON]   any LibreOffice command on that text (a range like B2:D4 in sheets)
      e.g. office uno f.docx .uno:Bold --select 'Resumen'
      a paragraph style (English style names):
      office uno f.docx .uno:StyleApply --args '{"Style":"Heading 1","FamilyName":"ParagraphStyles"}' --select 'Resultados'
  office save FILE                       write it back (nothing reaches the file until save)
  docx odt rtf xlsx ods csv pptx odp. To convert to PDF etc. use soffice --headless --convert-to.
U
      exit 2; }
    act=${1:-}; [ $# -gt 0 ] && shift
    case "$act" in open|read|replace|insert|set|uno|command|save) ;; ""|-h|--help|help) usage_office ;; *) echo "office: unknown action '$act'" >&2; usage_office ;; esac
    [ $# -ge 1 ] || usage_office
    f=$1; shift
    case "$f" in /*) ;; *) f="$PWD/$f" ;; esac
    q() { printf '"%s"' "$(esc "$1")"; }
    j="\"path\":$(q "$f")"; cells=""; pos=""
    while [ $# -gt 0 ]; do
      case "$1" in
        --regex) j="$j,\"regex\":true"; shift ;;
        --case) j="$j,\"match_case\":true"; shift ;;
        --sheet) j="$j,\"sheet\":$(q "${2:-}")"; shift 2 || usage_office ;;
        --max) j="$j,\"max_chars\":$(q "${2:-}")"; shift 2 || usage_office ;;
        --after) j="$j,\"after_paragraph\":$(q "${2:-}")"; shift 2 || usage_office ;;
        --start) j="$j,\"at\":\"start\""; shift ;;
        --end) j="$j,\"at\":\"end\""; shift ;;
        --select) j="$j,\"select\":$(q "${2:-}")"; shift 2 || usage_office ;;
        --args) j="$j,\"args\":$(q "${2:-}")"; shift 2 || usage_office ;;
        -h|--help) usage_office ;;
        *) if [ "$act" = set ]; then
             case "$1" in *=*) cells="$cells${cells:+,}$(q "${1%%=*}"):$(q "${1#*=}")" ;; *) echo "office set: expected CELL=VALUE, got '$1'" >&2; exit 2 ;; esac
           else pos="$pos
$1"; fi
           shift ;;
      esac
    done
    pos=${pos#?}   # positional args, one per line
    p1=$(printf '%s\n' "$pos" | sed -n 1p); p2=$(printf '%s\n' "$pos" | sed -n 2p)
    case "$act" in
      replace) [ -n "$p1" ] || usage_office; j="$j,\"action\":\"replace\",\"find\":$(q "$p1"),\"replace\":$(q "$p2")" ;;
      insert) [ -n "$pos" ] || usage_office
        t=""; while IFS= read -r ln; do t="$t${t:+\\n}$(esc "$ln")"; done <<EOT
$pos
EOT
        j="$j,\"action\":\"insert\",\"text\":\"$t\"" ;;
      set) [ -n "$cells" ] || usage_office; j="$j,\"action\":\"set_cells\",\"cells\":{$cells}" ;;
      uno|command) [ -n "$p1" ] || usage_office; case "$p1" in .uno:*) u=$p1 ;; *) u=".uno:$p1" ;; esac; j="$j,\"action\":\"command\",\"uno\":$(q "$u")" ;;
      *) j="$j,\"action\":\"$act\"" ;;
    esac
    hostcall edit "{$j}" 3000 ;;
  sandpie)
    case "${1:-}" in
      projects)
        hostcall projects '{}' 100 ;;
      folder)
        [ $# -ge 3 ] || { echo 'usage: sandpie folder TARGET "REASON"' >&2; exit 2; }
        t=$2; shift 2
        hostcall folder "$(printf '{"target":"%s","reason":"%s"}' "$(esc "$t")" "$(esc "$*")")" 0 ;;
      *) echo 'usage: sandpie projects | sandpie folder TARGET "REASON"   (list project folders | ask the user to move this conversation to one)' >&2; exit 2;;
    esac ;;
  *) echo "usage: websearch WORDS... | sandpie projects | sandpie folder TARGET REASON | look FILE | page FILE STEP... | office ACTION FILE ..." >&2; exit 2;;
esac
