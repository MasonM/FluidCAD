import type { TopAbs_ShapeEnum, TopoDS_Edge, TopoDS_Face } from "ocjs-fluidcad";
import { getOC } from "../init.js";
import { Explorer } from "../explorer.js";
import { Plane } from "../../math/plane.js";
import { mmTol } from "../../units/tolerance.js";
import type { HiddenLineEdges, ViewShape } from "./hidden-line.js";

/** Cosine / dot-product tolerance for axis alignment with the view normal. */
const DIR_TOL = 1e-6;

/** Height tolerance (mm) for coplanar cap faces and vertex height classification. */
const HEIGHT_TOL_MM = 1e-4;

/**
 * Fast-path orthographic projection for a single uniform-thickness prismatic
 * solid extruded along `plane.normal` (when neither hidden lines nor tangent
 * edges are requested):
 *
 * If every face of the solid is either:
 *   - a top planar cap (`normal · viewNormal ≈ +1`) at a single uniform height `hTop`,
 *   - a bottom planar cap (`normal · viewNormal ≈ -1`) at a single uniform height `hBottom < hTop`, or
 *   - a vertical wall parallel to `viewNormal` (plane, cylinder, or linear extrusion),
 * and every vertex lies on `hTop` or `hBottom`, then the exact visible view is
 * simply the boundary edges of the top cap face(s) (excluding any internal seam
 * shared by two coplanar top faces, degenerated edges, and recorded render seams).
 *
 * Returns `null` for any other geometry so callers fall back seamlessly to
 * full 3D hidden-line removal (`ViewProjection.project`).
 */
export class PlanarProjection {
  static tryProject(viewShape: ViewShape, plane: Plane): HiddenLineEdges | null {
    const oc = getOC();
    const SHAPE = oc.TopAbs_ShapeEnum.TopAbs_SHAPE as TopAbs_ShapeEnum;
    const FACE = oc.TopAbs_ShapeEnum.TopAbs_FACE as TopAbs_ShapeEnum;
    const EDGE = oc.TopAbs_ShapeEnum.TopAbs_EDGE as TopAbs_ShapeEnum;
    const VERTEX = oc.TopAbs_ShapeEnum.TopAbs_VERTEX as TopAbs_ShapeEnum;
    const REVERSED = oc.TopAbs_Orientation.TopAbs_REVERSED;
    const SurfaceType = oc.GeomAbs_SurfaceType;

    const nx = plane.normal.x;
    const ny = plane.normal.y;
    const nz = plane.normal.z;
    const ox = plane.origin.x;
    const oy = plane.origin.y;
    const oz = plane.origin.z;
    const heightTol = mmTol(HEIGHT_TOL_MM);

    const topFaces: TopoDS_Face[] = [];
    let hTop: number | null = null;
    let hBottom: number | null = null;
    let bottomCount = 0;

    const faceExp = new oc.TopExp_Explorer(viewShape.shape, FACE, SHAPE);
    const faceMap = new oc.TopTools_MapOfShape();
    try {
      while (faceExp.More()) {
        const raw = faceExp.Current();
        if (!faceMap.Add(raw)) {
          raw.delete();
          faceExp.Next();
          continue;
        }
        const face = oc.TopoDS.Face(raw);
        raw.delete();

        const adaptor = new oc.BRepAdaptor_Surface(face, false);
        let keepTopFace = false;
        let ok = false;
        try {
          const type = adaptor.GetType();
          if (type === SurfaceType.GeomAbs_Plane) {
            const pln = adaptor.Plane();
            const ax = pln.Axis();
            const dir = ax.Direction();
            const loc = pln.Location();
            const sign = face.Orientation() === REVERSED ? -1 : 1;
            const dot = sign * (dir.X() * nx + dir.Y() * ny + dir.Z() * nz);
            const h = (loc.X() - ox) * nx + (loc.Y() - oy) * ny + (loc.Z() - oz) * nz;
            loc.delete();
            dir.delete();
            ax.delete();
            pln.delete();

            if (dot >= 1 - DIR_TOL) {
              if (hTop === null) {
                hTop = h;
              } else if (Math.abs(h - hTop) > heightTol) {
                return null;
              }
              keepTopFace = true;
              ok = true;
            } else if (dot <= -1 + DIR_TOL) {
              if (hBottom === null) {
                hBottom = h;
              } else if (Math.abs(h - hBottom) > heightTol) {
                return null;
              }
              bottomCount++;
              ok = true;
            } else if (Math.abs(dot) <= DIR_TOL) {
              ok = true;
            }
          } else if (type === SurfaceType.GeomAbs_Cylinder) {
            const cyl = adaptor.Cylinder();
            const ax = cyl.Axis();
            const dir = ax.Direction();
            const dot = Math.abs(dir.X() * nx + dir.Y() * ny + dir.Z() * nz);
            dir.delete();
            ax.delete();
            cyl.delete();
            ok = dot >= 1 - DIR_TOL;
          } else if (type === SurfaceType.GeomAbs_SurfaceOfExtrusion) {
            const dir = adaptor.Direction();
            const dot = Math.abs(dir.X() * nx + dir.Y() * ny + dir.Z() * nz);
            dir.delete();
            ok = dot >= 1 - DIR_TOL;
          }
        } finally {
          adaptor.delete();
        }

        if (!ok) {
          face.delete();
          return null;
        }
        if (keepTopFace) {
          topFaces.push(face);
        } else {
          face.delete();
        }
        faceExp.Next();
      }

      if (topFaces.length === 0 || bottomCount === 0 || hTop === null || hBottom === null || hTop <= hBottom + heightTol) {
        return null;
      }

      // Every vertex must lie on either the top cap or the bottom cap (rules out
      // intermediate ledges, pockets, or overhangs).
      const vertExp = new oc.TopExp_Explorer(viewShape.shape, VERTEX, SHAPE);
      const vertMap = new oc.TopTools_MapOfShape();
      try {
        while (vertExp.More()) {
          const raw = vertExp.Current();
          if (!vertMap.Add(raw)) {
            raw.delete();
            vertExp.Next();
            continue;
          }
          const vertex = oc.TopoDS.Vertex(raw);
          raw.delete();
          const pnt = oc.BRep_Tool.Pnt(vertex);
          const h = (pnt.X() - ox) * nx + (pnt.Y() - oy) * ny + (pnt.Z() - oz) * nz;
          pnt.delete();
          vertex.delete();
          if (Math.abs(h - hTop) > heightTol && Math.abs(h - hBottom) > heightTol) {
            return null;
          }
          vertExp.Next();
        }
      } finally {
        vertExp.delete();
        vertMap.delete();
      }

      // Collect boundary edges of topFaces: edges shared by two coplanar top
      // faces (or visited twice on one face) are internal seams and dropped.
      const seenOnce = new oc.TopTools_MapOfShape();
      const seenTwice = new oc.TopTools_MapOfShape();
      const skipSet = new oc.TopTools_MapOfShape();
      const candidates: TopoDS_Edge[] = [];
      try {
        if (viewShape.renderSeams) {
          for (const seam of viewShape.renderSeams) {
            skipSet.Add(seam);
          }
        }
        for (const face of topFaces) {
          const edgeExp = new oc.TopExp_Explorer(face, EDGE, SHAPE);
          try {
            while (edgeExp.More()) {
              const raw = edgeExp.Current();
              if (seenOnce.Add(raw)) {
                candidates.push(oc.TopoDS.Edge(raw));
              } else {
                seenTwice.Add(raw);
              }
              raw.delete();
              edgeExp.Next();
            }
          } finally {
            edgeExp.delete();
          }
        }

        const visible: TopoDS_Edge[] = [];
        for (const edge of candidates) {
          if (seenTwice.Contains(edge) || skipSet.Contains(edge) || oc.BRep_Tool.Degenerated(edge)) {
            edge.delete();
          } else {
            visible.push(edge);
          }
        }
        return {
          visible,
          tangent: [],
          hidden: [],
          dispose() {
            Explorer.deleteAll(this.visible);
            this.visible = [];
          },
        };
      } finally {
        seenOnce.delete();
        seenTwice.delete();
        skipSet.delete();
      }
    } finally {
      faceExp.delete();
      faceMap.delete();
      Explorer.deleteAll(topFaces);
    }
  }
}
