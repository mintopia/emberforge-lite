Status: superseded by ADR-0013 (vision), ADR-0009 (lighting), ADR-0010 (walls/doors)

# Manual fog for v1; dynamic vision/lighting deferred

v1 fog is painted entirely by hand with reveal/hide brushes. Automatic line-of-sight, dynamic lighting, and the wall/door geometry they require are explicitly out of scope for now, but are a known desired future direction.

Chosen because auto-vision is a large subsystem (wall geometry, per-source vision polygons, occlusion) that only pays off alongside movable tokens — which are also deferred (overlays are static). To keep the door open, Fog stays its own independent layer of the Scene model: a future walls/vision layer can be added alongside it and compute reveals into a mask without redesigning scenes, overlays, or the raster Fog already built. Nothing about the v1 fog representation should assume it is the *only* way the mask can ever be produced.
