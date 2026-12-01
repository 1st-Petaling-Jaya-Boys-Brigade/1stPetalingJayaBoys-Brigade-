/**
 * Builds a single-sheet .xlsx with Excel's "Place in Cell" image values.
 * Values are literal text, submission dates, or PNG bytes.
 */
(function() {
  'use strict';

  const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const documentRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
  const packageNs = 'http://schemas.openxmlformats.org/package/2006/';
  const richNs = 'http://schemas.microsoft.com/office/spreadsheetml/2017/richdata';
  const richRelNs = 'http://schemas.microsoft.com/office/spreadsheetml/2022/richvaluerel';
  const officeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const mime = officeType + 'sheet';
  const encoder = new TextEncoder();
  const dateParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });

  function escapeXmlText(value) {
    // SpreadsheetML treats literal _xNNNN_ sequences as escape codes.
    return String(value ?? '').slice(0, 32767)
      .replace(/_x[0-9a-fA-F]{4}_/g, token => '_x005F_' + token.slice(1))
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
  }

  function excelDate(date) {
    const values = Object.fromEntries(dateParts.formatToParts(date).map(part => [part.type, Number(part.value)]));
    return Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute, values.second) / 86400000 + 25569;
  }

  function columnName(index) {
    let name = '';
    for (let column = index + 1; column > 0; column = Math.floor((column - 1) / 26)) {
      name = String.fromCharCode(65 + (column - 1) % 26) + name;
    }
    return name;
  }

  function relationships(entries) {
    return '<Relationships xmlns="' + packageNs + 'relationships">' +
      entries.map(([type, target], i) => '<Relationship Id="rId' + (i + 1) +
        '" Type="' + type + '" Target="' + target + '"/>').join('') + '</Relationships>';
  }

  function addPictureParts(parts, links, overrides, images) {
    const richParts = [
      ['metadata.xml', officeType + 'sheetMetadata', documentRel + 'sheetMetadata'],
      ['richData/richValueRel.xml', 'application/vnd.ms-excel.richvaluerel', 'http://schemas.microsoft.com/office/2022/10/relationships/richValueRel'],
      ['richData/rdrichvalue.xml', 'application/vnd.ms-excel.rdrichvalue', 'http://schemas.microsoft.com/office/2017/06/relationships/rdRichValue'],
      ['richData/rdrichvaluestructure.xml', 'application/vnd.ms-excel.rdrichvaluestructure', 'http://schemas.microsoft.com/office/2017/06/relationships/rdRichValueStructure'],
      ['richData/rdRichValueTypes.xml', 'application/vnd.ms-excel.rdrichvaluetypes', 'http://schemas.microsoft.com/office/2017/06/relationships/rdRichValueTypes']
    ];
    for (const [name, type, rel] of richParts) {
      links.push([rel, name]);
      overrides.push(['xl/' + name, type + '+xml']);
    }

    parts['xl/metadata.xml'] = '<metadata xmlns="' + sheetNs + '" xmlns:xlrd="' + richNs + '">' +
      '<metadataTypes count="1"><metadataType name="XLRICHVALUE" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1"/></metadataTypes>' +
      '<futureMetadata name="XLRICHVALUE" count="' + images.length + '">' + images.map((_, i) =>
        '<bk><extLst><ext uri="{3e2802c4-a4d2-4d8b-9148-e3be6c30e623}"><xlrd:rvb i="' + i + '"/></ext></extLst></bk>').join('') +
      '</futureMetadata><valueMetadata count="' + images.length + '">' +
      images.map((_, i) => '<bk><rc t="1" v="' + i + '"/></bk>').join('') + '</valueMetadata></metadata>';
    parts['xl/richData/richValueRel.xml'] = '<richValueRels xmlns="' + richRelNs + '" xmlns:r="' + documentRel.slice(0, -1) + '">' +
      images.map((_, i) => '<rel r:id="rId' + (i + 1) + '"/>').join('') + '</richValueRels>';
    parts['xl/richData/rdrichvalue.xml'] = '<rvData xmlns="' + richNs + '" count="' + images.length + '">' +
      images.map((_, i) => '<rv s="0"><v>' + i + '</v><v>5</v><v>Signature</v></rv>').join('') + '</rvData>';
    parts['xl/richData/rdrichvaluestructure.xml'] = '<rvStructures xmlns="' + richNs + '" count="1">' +
      '<s t="_localImage"><k n="_rvRel:LocalImageIdentifier" t="i"/><k n="CalcOrigin" t="i"/><k n="Text" t="s"/></s></rvStructures>';
    parts['xl/richData/rdRichValueTypes.xml'] = '<rvTypesInfo xmlns="' + richNs + '2"><global><keyFlags>' +
      '<key name="_Self"><flag name="ExcludeFromFile" value="1"/><flag name="ExcludeFromCalcComparison" value="1"/></key>' +
      ['_DisplayString', '_Flags', '_Format', '_SubLabel', '_Attribution', '_Icon', '_Display', '_CanonicalPropertyNames', '_ClassificationId']
        .map(name => '<key name="' + name + '"><flag name="ExcludeFromCalcComparison" value="1"/></key>').join('') +
      '</keyFlags></global></rvTypesInfo>';
    parts['xl/richData/_rels/richValueRel.xml.rels'] = relationships(images.map((bytes, i) => {
      const name = 'media/image' + (i + 1) + '.png';
      parts['xl/' + name] = bytes;
      return [documentRel + 'image', '../' + name];
    }));
  }

  function createFormResponseWorkbook(headers, rows) {
    const images = [];
    const imageColumns = new Set();
    const sheetRows = [headers, ...rows].map((row, i) => {
      let hasImage = false;
      const cells = row.map((value, col) => {
        const cell = '<c r="' + columnName(col) + (i + 1) + '"';
        if (value instanceof Uint8Array) {
          hasImage = true;
          imageColumns.add(col);
          return cell + ' t="e" vm="' + images.push(value) + '"><v>#VALUE!</v></c>';
        }
        if (value instanceof Date) {
          return Number.isNaN(value.getTime()) ? '' : cell + ' s="1"><v>' + excelDate(value) + '</v></c>';
        }
        return cell + ' t="inlineStr"><is><t xml:space="preserve">' + escapeXmlText(value) + '</t></is></c>';
      }).join('');
      return '<row r="' + (i + 1) + '"' + (hasImage ? ' ht="57" customHeight="1"' : '') + '>' + cells + '</row>';
    });
    const columns = headers.map((_, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) +
      '" width="' + (i === 0 || imageColumns.has(i) ? 29 : 23) + '" customWidth="1"/>').join('');

    const parts = {
      '_rels/.rels': relationships([[documentRel + 'officeDocument', 'xl/workbook.xml']]),
      'xl/workbook.xml': '<workbook xmlns="' + sheetNs + '" xmlns:r="' + documentRel.slice(0, -1) + '"><sheets><sheet name="Responses" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/worksheets/sheet1.xml': '<worksheet xmlns="' + sheetNs + '"><cols>' + columns + '</cols><sheetData>' + sheetRows.join('') + '</sheetData></worksheet>',
      'xl/styles.xml': '<styleSheet xmlns="' + sheetNs + '">' +
        '<numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy&quot;, &quot;h:mm:ss AM/PM"/></numFmts>' +
        '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>' +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
    };
    const links = [[documentRel + 'worksheet', 'worksheets/sheet1.xml'], [documentRel + 'styles', 'styles.xml']];
    const overrides = [
      ['xl/workbook.xml', mime + '.main+xml'],
      ['xl/worksheets/sheet1.xml', officeType + 'worksheet+xml'],
      ['xl/styles.xml', officeType + 'styles+xml']
    ];
    if (images.length) addPictureParts(parts, links, overrides, images);
    parts['xl/_rels/workbook.xml.rels'] = relationships(links);
    parts['[Content_Types].xml'] = '<Types xmlns="' + packageNs + 'content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      (images.length ? '<Default Extension="png" ContentType="image/png"/>' : '') +
      overrides.map(([name, type]) => '<Override PartName="/' + name + '" ContentType="' + type + '"/>').join('') + '</Types>';
    return zipWorkbook(parts);
  }

  // XLSX is a ZIP container. Store entries directly since the PNG images are already compressed.
  function zipWorkbook(parts) {
    const entries = Object.entries(parts);
    if (entries.length > 65535) throw new Error('Workbook exceeds ZIP entry limit');
    const localParts = [];
    const directoryParts = [];
    let localSize = 0;
    let directorySize = 0;
    const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
      let crc = i;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
      return crc;
    });

    for (const [path, content] of entries) {
      const name = encoder.encode(path);
      const data = typeof content === 'string' ? encoder.encode('<?xml version="1.0" encoding="UTF-8"?>\n' + content) : content;
      let crc = 0xFFFFFFFF;
      for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xFF];
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034B50, true);
      local.setUint16(4, 20, true);
      local.setUint16(12, 33, true); // DOS date for 1980-01-01
      local.setUint32(14, crc ^ 0xFFFFFFFF, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);

      const central = new DataView(new ArrayBuffer(46));
      central.setUint32(0, 0x02014B50, true);
      central.setUint16(4, 20, true);
      new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4, 26));
      central.setUint32(42, localSize, true);
      localParts.push(local.buffer, name, data);
      directoryParts.push(central.buffer, name);
      localSize += local.byteLength + name.length + data.length;
      directorySize += central.byteLength + name.length;
    }
    if (localSize + directorySize >= 0xFFFFFFFF) throw new Error('Workbook exceeds ZIP size limit');
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054B50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, directorySize, true);
    end.setUint32(16, localSize, true);
    return new Blob([...localParts, ...directoryParts, end.buffer], { type: mime });
  }

  if (typeof window !== 'undefined') window.createFormResponseWorkbook = createFormResponseWorkbook;
  if (typeof module !== 'undefined' && module.exports) module.exports = createFormResponseWorkbook;
})();
