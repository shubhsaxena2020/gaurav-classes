import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { display, type Grid } from "./spec";

const drawing = "http://schemas.openxmlformats.org/drawingml/2006";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const link = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${rel}/${type}" Target="${target}"/>`;
const links = (body: string) => header + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
const graphic = (id: string) => `<a:graphic xmlns:a="${drawing}/main"><a:graphicData uri="${drawing}/chart"><c:chart xmlns:c="${drawing}/chart" xmlns:r="${rel}" r:id="${id}"/></a:graphicData></a:graphic>`;

// Both applications use the same DrawingML chart. Include the point cache for viewers
// that do not open the workbook, and absolute ranges for editing in Office.
function chart(g: Grid, sheet: string, word: boolean) {
  const line = g.kind === "line", donut = g.kind === "donut", stacked = g.kind === "stacked";
  const horizontal = !line && !donut && g.rows.some(row => String(row[0]).length > 15);
  const style = line ? "lineChart" : donut ? "doughnutChart" : "barChart";
  const unit = g.columns[1].type;
  const fmt = unit === "rupees" ? "&quot;₹&quot;#,##0.00" : unit === "percent" ? "0.0%" : "General";
  const cache = (col: number, numeric: boolean) => {
    const letter = String.fromCharCode(65 + col), t = numeric ? "num" : "str";
    const points = g.rows.map((r, i) => {
      const v = numeric ? Number(r[col]) / (unit === "percent" ? 100 : 1) : xml(display(r[col], g.columns[col].type));
      return `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`;
    });
    return `<c:${t}Ref><c:f>'${xml(sheet)}'!$${letter}$4:$${letter}$${3 + g.rows.length}</c:f>
      <c:${t}Cache>${numeric ? "<c:formatCode>" + fmt + "</c:formatCode>" : ""}<c:ptCount val="${points.length}"/>${points.join("")}</c:${t}Cache></c:${t}Ref>`;
  };
  const series = g.columns.slice(1).map((c, i) => {
    const fill = `<a:solidFill><a:srgbClr val="${["00796F","346298","D57837","765D96","60802D","AA4965"][i]}"/></a:solidFill>`;
    const paint = line ? `<a:ln w="30000">${fill}</a:ln>` : fill;
    return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:v>${xml(c.label)}</c:v></c:tx>
      ${donut ? "" : "<c:spPr>" + paint + "</c:spPr>"}<c:cat>${cache(0, false)}</c:cat><c:val>${cache(i + 1, true)}</c:val></c:ser>`;
  }).join("");
  const min = g.rows.every(row => row.slice(1).every(v => Number(v) >= 0)) ? '<c:min val="0"/>' : "";
  const pct = unit === "percent" && min && g.rows.every(r => r.slice(1).every(v => Number(v) <= 100));
  const peak = Math.max(...g.rows.flatMap(r => r.slice(1).map(v => Math.abs(Number(v)))));
  const magnitude = 10 ** Math.floor(Math.log10(peak / 4 || 1));
  const step = magnitude * Math.ceil(peak / (4 * magnitude));
  const axisFormat = horizontal && unit === "rupees" && step >= 1 ? "&quot;₹&quot;#,##0" : fmt;
  const axes = `<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? "l" : "b"}"/><c:tickLblPos val="nextTo"/><c:crossAx val="2"/></c:catAx>
    <c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/>${pct ? '<c:max val="1"/>' : ""}${min}</c:scaling><c:delete val="0"/><c:axPos val="${horizontal ? "b" : "l"}"/><c:majorGridlines/><c:numFmt formatCode="${axisFormat}" sourceLinked="0"/><c:tickLblPos val="nextTo"/><c:crossAx val="1"/>${pct ? '<c:majorUnit val="0.25"/>' : horizontal && step && !stacked ? '<c:majorUnit val="' + step + '"/>' : ""}</c:valAx>`;
  return header + `<c:chartSpace xmlns:c="${drawing}/chart" xmlns:a="${drawing}/main" xmlns:r="${rel}">
    <c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:${style}>
    ${donut ? '<c:varyColors val="1"/>' : line ? '<c:grouping val="standard"/>' : '<c:barDir val="' + (horizontal ? "bar" : "col") + '"/><c:grouping val="' + (stacked ? "stacked" : "clustered") + '"/>'}
    ${series}${stacked ? '<c:overlap val="100"/>' : ""}${donut ? '<c:holeSize val="55"/>' : '<c:axId val="1"/><c:axId val="2"/>'}
    </c:${style}>${donut ? "" : axes}</c:plotArea>${donut || g.columns.length > 2 ? '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>' : ""}<c:plotVisOnly val="1"/></c:chart>
    ${word ? '<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData>' : ""}</c:chartSpace>`;
}

export type OfficeChart = { grid: Grid; index: number; sheet: string; workbook?: Buffer };
export function addCharts(bytes: Buffer, charts: OfficeChart[]) {
  if (!charts.length) return bytes;
  const zip = unzipSync(bytes);
  const write = (path: string, body: string) => { zip[path] = strToU8(body); };
  const append = (path: string, tag: string, content: string) =>
    write(path, strFromU8(zip[path]).replace("</" + tag + ">", () => content + "</" + tag + ">"));
  const type = (path: string, kind: string) => append("[Content_Types].xml", "Types",
    `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${kind}+xml"/>`);
  for (const { grid, index: n, sheet, workbook } of charts) {
    const part = (workbook ? "word" : "xl") + "/charts/chart" + n + ".xml";
    type(part, "drawingml.chart");
    write(part, chart(grid, sheet, !!workbook));
    if (workbook) {
      const id = "rIdChart" + n;
      zip[`word/embeddings/data${n}.xlsx`] = new Uint8Array(workbook);
      append("[Content_Types].xml", "Types", `<Override PartName="/word/embeddings/data${n}.xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>`);
      append("word/_rels/document.xml.rels", "Relationships", link(id, "chart", `charts/chart${n}.xml`));
      write(`word/charts/_rels/chart${n}.xml.rels`, links(link("rId1", "package", `../embeddings/data${n}.xlsx`)));
      const inline = `<w:drawing><wp:inline xmlns:wp="${drawing}/wordprocessingDrawing"><wp:extent cx="5850000" cy="2650000"/><wp:docPr id="${n}" name="Chart ${n}"/>${graphic(id)}</wp:inline></w:drawing>`;
      write("word/document.xml", strFromU8(zip["word/document.xml"]).replace(`<w:t xml:space="preserve">${id}</w:t>`, inline));
    } else {
      const path = `xl/drawings/drawing${n}.xml`;
      const rels = `xl/drawings/_rels/drawing${n}.xml.rels`;
      if (!zip[path]) {
        type(path, "drawing");
        append(`xl/worksheets/sheet${n}.xml`, "worksheet", '<drawing r:id="rIdDrawing"/>');
        write(`xl/worksheets/_rels/sheet${n}.xml.rels`, links(link("rIdDrawing", "drawing", `../drawings/drawing${n}.xml`)));
        write(path, header + `<xdr:wsDr xmlns:xdr="${drawing}/spreadsheetDrawing" xmlns:a="${drawing}/main"></xdr:wsDr>`);
        write(rels, links(""));
      }
      append(rels, "Relationships", link("rIdChart", "chart", `../charts/chart${n}.xml`));
      append(path, "xdr:wsDr", `<xdr:oneCellAnchor>
        <xdr:from><xdr:col>${grid.columns.length + 1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>2</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
        <xdr:ext cx="5600000" cy="3250000"/><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart ${n}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
        <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>${graphic("rIdChart")}</xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`);
    }
  }
  return Buffer.from(zipSync(zip, { level: 6 }));
}
