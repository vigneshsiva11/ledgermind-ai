// In-memory, synthetic INR examples. No uploaded document is ever served.
export const example=[
  'Invoice: INV-8201','Vendor: Orion Office Systems','PO: PO-5200','Date: 2026-12-18',
  'Line | SKU | Description | Qty | Unit INR | Total INR',
  '10 | Laptop | Office notebook | 10 | 30000.00 | 300000.00',
  '20 | Monitor | External display | 20 | 10000.00 | 200000.00',
  '30 | Keyboard | USB keyboard | 25 | 1500.00 | 37500.00',
  'Total: 537500.00'
];
export function samplePdf(rows=example,pages=1){
  const text=rows.map(row=>'('+row.replace(/[()\\]/g,'\\$&')+') Tj T*').join('\n');
  const stream=!rows.length?'q 200 0 0 200 20 20 cm BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID 80> EI Q\n':'BT /F 11 Tf 48 740 Td 21 TL '+text+' ET\n';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count '+pages+' /Kids ['+Array.from({length:pages},(_,i)=>(i+5)+' 0 R').join(' ')+'] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'endstream',
    ...Array(pages).fill('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F 3 0 R >> >> /Contents 4 0 R >>')];
  let pdf='%PDF-1.4\n',xref='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n';
  objects.forEach((obj,i)=>{
    xref+=String(Buffer.byteLength(pdf)).padStart(10,'0')+' 00000 n \n';
    pdf+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';
  });
  return Buffer.from(pdf+xref+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+Buffer.byteLength(pdf)+'\n%%EOF\n');
}
