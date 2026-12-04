import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFile, safeName, extOf, MAX_BYTES } from '../src/lib/announcement-files.ts';

test('tipos de documento comuns aceitos; executável e compactado recusados', () => {
  const ok = (name, type, size = 1000) => checkFile({ name, type, size });
  assert.equal(ok('Edital.PDF', 'application/pdf').kind, 'pdf');
  assert.equal(ok('Ata.docx', '').kind, 'doc', 'celular sem tipo: usa a extensão');
  assert.equal(ok('Contas.xlsx', 'application/octet-stream').mime, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(ok('lista.csv', 'text/csv').kind, 'sheet');
  assert.equal(ok('foto.jpeg', 'image/jpeg').ext, 'jpg');
  for (const name of ['virus.exe', 'app.apk', 'pacote.zip', 'arquivos.rar', 'script.js', 'semextensao']) assert.equal(ok(name, '').ok, false, name);
  assert.match(ok('falso.pdf', 'application/x-msdownload').error, /não corresponde/);
  assert.match(ok('grande.pdf', 'application/pdf', MAX_BYTES + 1).error, /20 MB/);
  assert.equal(ok('vazio.pdf', 'application/pdf', 0).ok, false);
});

test('nome exibido: sem caminho nem caracteres proibidos, extensão preservada', () => {
  assert.equal(safeName('C:\\docs\\Ata: <final>.pdf'), 'Ata final.pdf');
  assert.equal(safeName('../../etc/passwd.txt'), 'passwd.txt');
  assert.equal(safeName('...oculto.pdf'), 'oculto.pdf');
  const long = safeName(`${'a'.repeat(200)}.docx`);
  assert.equal(long.length, 120); assert.equal(extOf(long), 'docx');
});
