# Converte docs/legal/Contrato_Portaria_Prime_v1_2_Comodato_Celular.docx em markdown do contrato v1.2,
# palavra por palavra, trocando só os campos [rótulo] pelos placeholders dinâmicos do template.
import zipfile, re, html, sys, json
# Uso: python -I scripts/contrato-docx-para-md.py <arquivo.docx> docs/legal/contrato-saas.md "<frontmatter --- ... --->"
src, dst_md, front = sys.argv[1], sys.argv[2], sys.argv[3]
x = zipfile.ZipFile(src).read('word/document.xml').decode('utf8')
body = x[x.index('<w:body>'):]

def ptext(p):
    out = []
    for tok in re.finditer(r'<w:t(?: [^>]*)?>([^<]*)</w:t>|<w:br/>|<w:tab/>', p):
        if tok.group(0) == '<w:br/>': out.append('\n')
        elif tok.group(0) == '<w:tab/>': out.append(' ')
        else: out.append(html.unescape(tok.group(1)))
    return ''.join(out)

blocks = []
for m in re.finditer(r'<w:tbl>.*?</w:tbl>|<w:p[ >].*?</w:p>|<w:p/>', body, flags=re.S):
    b = m.group(0)
    if b.startswith('<w:tbl>'):
        rows = []
        for r in re.findall(r'<w:tr[ >].*?</w:tr>', b, flags=re.S):
            rows.append([[ptext(p) for p in re.findall(r'<w:p[ >].*?</w:p>', c, flags=re.S)] for c in re.findall(r'<w:tc>.*?</w:tc>', r, flags=re.S)])
        blocks.append(('table', rows))
    elif b != '<w:p/>':
        t = ptext(b)
        if t.strip(): blocks.append(('p', t))

FIELDS = {
  'nome do condomínio': '{{CONDOMINIO_NOME}}', 'CNPJ/CPF do condomínio': '{{CONDOMINIO_CNPJ}}', 'endereço do condomínio': '{{CONDOMINIO_ENDERECO}}',
  'nome do síndico': '{{SINDICO_NOME}}', 'CPF do síndico': '{{SINDICO_CPF}}', 'e-mail do síndico': '{{SINDICO_EMAIL}}', 'WhatsApp do síndico': '{{SINDICO_TELEFONE}}',
  'data da contratação': '{{DATA_EXTENSO_CONTRATO}}', 'ID na Autentique': '{{AUTENTIQUE_DOCUMENT_ID}}', 'hash do documento': '{{CONTRACT_SHA256_HASH}}',
  'nome do plano e ciclo': '{{PLANO_NOME}}', 'faixa de unidades': '{{PLANO_FAIXA_UNIDADES}}', 'limite de unidades e portarias': '{{PLANO_LIMITE_DESCRICAO}}',
  'valor da mensalidade': 'R$ {{PLANO_VALOR_MENSAL}}', 'valor por extenso': '{{PLANO_VALOR_EXTENSO}}',
  'custo de referência por unidade/mês': '{{PLANO_CUSTO_UNIDADE_DESCRICAO}}',
  'modelo do aparelho': '{{EQUIPAMENTO_MODELO}}', 'IMEI do aparelho': '{{EQUIPAMENTO_IMEI}}', 'acessórios entregues': '{{EQUIPAMENTO_ACESSORIOS}}',
  'taxa de implantação': '{{TAXA_IMPLANTACAO_DESCRICAO}}', 'treinamento presencial': '{{TREINAMENTO_PRESENCIAL_DESCRICAO}}',
  'início do teste': '{{DATA_INICIO_TRIAL}}', 'fim do teste': '{{DATA_FIM_TRIAL}}', 'dia de vencimento': '{{DIA_VENCIMENTO}}',
}
KEEP = {'Assinado Eletronicamente via Autentique'}
def fields(t):
    def f(m):
        k = m.group(1)
        if k in KEEP: return m.group(0)
        if k not in FIELDS: raise SystemExit(f'Campo sem placeholder: [{k}]')
        return FIELDS[k]
    return re.sub(r'\[([^\]]+)\]', f, t)

out = []; anexo = False
for i, (kind, v) in enumerate(blocks):
    if kind == 'table':
        if len(v[0]) == 2 and any('CONTRATADA:' in ''.join(c) for c in v[0]):  # bloco de assinaturas
            for cell in v[0]:
                lines = [fields(l.strip()) for p in cell for l in p.split(chr(10)) if l.strip()]
                out.append('**' + lines[0] + '**')
                out += lines[1:]
            for row in v[1:]:  # linhas seguintes (ex.: dispensa de testemunhas)
                out += [fields(l.strip()) for c in row for p in c for l in p.split(chr(10)) if l.strip()]
            continue
        hdr, *rows = [[fields(''.join(c)) for c in r] for r in v]
        out.append('\n'.join(['| ' + ' | '.join(hdr) + ' |', '| ' + ' | '.join('---' for _ in hdr) + ' |'] + ['| ' + ' | '.join(r) + ' |' for r in rows]))
        continue
    t = fields(v)
    if i == 0: out.append('# ' + t); continue
    if i == 1: out.append('**' + t + '**'); continue
    if re.match(r'^(CLÁUSULA|ANEXO) ', t):
        anexo = t.startswith('ANEXO'); out.append('## ' + t); continue
    out.append(('- ' + t) if anexo else t)

md = front.strip() + '\n\n' + '\n\n'.join(out) + '\n'
open(dst_md, 'w', encoding='utf8', newline='\r\n').write(md)
print(json.dumps({'blocks': len(blocks), 'chars': len(md), 'placeholders': sorted(set(re.findall(r'\{\{[A-Z_]+\}\}', md)))}, ensure_ascii=False))
