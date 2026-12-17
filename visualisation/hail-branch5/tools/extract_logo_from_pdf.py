"""Extract a vector logo from a page of the design-package PDF as an SVG.

The official Mansour Gold logo appears in the PDF as vector paths (copper fill
#A86B45). This pulls every path of that colour inside a box on one page and writes
them to an SVG that build_shop.py imports and extrudes in gold.

    python tools/extract_logo_from_pdf.py PACKAGE.pdf assets/mansour_logo_horizontal.svg --page 1 --box 190,485,115,175
    python tools/extract_logo_from_pdf.py PACKAGE.pdf assets/mansour_logo_stacked.svg   --page 1 --box 478,528,250,295

--box is x0,x1,y0,y1 in PDF points from the top-left corner of the page.
The defaults are the two logos on sheet G-000 (cover) of the R6 package.
Needs: pip install pypdfium2
"""
import argparse
import ctypes

import pypdfium2 as pdfium
import pypdfium2.raw as raw


def fill_rgb(obj):
    r, g, b, a = (ctypes.c_uint() for _ in range(4))
    raw.FPDFPageObj_GetFillColor(obj.raw, r, g, b, a)
    return r.value, g.value, b.value


def path_d(obj, page_h):
    m = raw.FS_MATRIX()
    raw.FPDFPageObj_GetMatrix(obj.raw, ctypes.byref(m))

    def tr(x, y):
        return m.a * x + m.c * y + m.e, page_h - (m.b * x + m.d * y + m.f)

    segs = []
    for i in range(raw.FPDFPath_CountSegments(obj.raw)):
        s = raw.FPDFPath_GetPathSegment(obj.raw, i)
        x, y = ctypes.c_float(), ctypes.c_float()
        raw.FPDFPathSegment_GetPoint(s, ctypes.byref(x), ctypes.byref(y))
        segs.append((raw.FPDFPathSegment_GetType(s), tr(x.value, y.value), raw.FPDFPathSegment_GetClose(s)))
    out, j = [], 0
    while j < len(segs):
        typ, pt, close = segs[j]
        if typ == raw.FPDF_SEGMENT_MOVETO:
            out.append("M%.3f %.3f" % pt)
        elif typ == raw.FPDF_SEGMENT_LINETO:
            out.append("L%.3f %.3f" % pt)
        elif typ == raw.FPDF_SEGMENT_BEZIERTO:
            a, b, c = segs[j][1], segs[j + 1][1], segs[j + 2][1]
            close = segs[j + 2][2]
            out.append("C%.3f %.3f %.3f %.3f %.3f %.3f" % (a + b + c))
            j += 2
        if close:
            out.append("Z")
        j += 1
    return " ".join(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf")
    ap.add_argument("out_svg")
    ap.add_argument("--page", type=int, default=1, help="1-based page number")
    ap.add_argument("--box", default="190,485,115,175", help="x0,x1,y0,y1 in points, top-left origin")
    ap.add_argument("--color", default="168,107,69", help="fill colour of the logo paths (R,G,B)")
    ap.add_argument("--tolerance", type=int, default=30)
    a = ap.parse_args()
    x0, x1, y0, y1 = (float(v) for v in a.box.split(","))
    target = [int(v) for v in a.color.split(",")]
    page = pdfium.PdfDocument(a.pdf)[a.page - 1]
    page_h = page.get_size()[1]
    paths = []
    for o in page.get_objects(max_depth=10):
        if o.type != raw.FPDF_PAGEOBJ_PATH:
            continue
        l, b, r, t = o.get_bounds()
        if l < x0 or r > x1 or (page_h - t) < y0 or (page_h - b) > y1:
            continue
        if sum(abs(c - k) for c, k in zip(fill_rgb(o), target)) > a.tolerance:
            continue
        paths.append(path_d(o, page_h))
    svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="%g %g %g %g">\n' % (x0, y0, x1 - x0, y1 - y0)
    svg += "".join('<path fill="#B39558" fill-rule="nonzero" d="%s"/>\n' % d for d in paths) + "</svg>\n"
    with open(a.out_svg, "w") as f:
        f.write(svg)
    print(f"{len(paths)} paths -> {a.out_svg}")


if __name__ == "__main__":
    main()
