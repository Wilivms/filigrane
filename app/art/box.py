"""Renders one safe-deposit box, seen straight on: door closed to open, with several contents. Tiles assemble into a wall.
usage: box.py OUTDIR SCALE SPP jobs...   job = size:content:frame  (size s|l|b ; content bars|coins|notes|empty)"""
import bpy, math, sys, random, os, time
out, SC, SPP = sys.argv[1], float(sys.argv[2]), int(sys.argv[3]); jobs = sys.argv[4:]; os.makedirs(out, exist_ok=True)
F = 8
def mat(name, col, metal=0., rough=.4, bump=0., scale=60., coat=0., emit=None, brushed=False):
    m = bpy.data.materials.new(name); m.use_nodes = True; t = m.node_tree; b = t.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*col, 1); b.inputs['Metallic'].default_value = metal; b.inputs['Roughness'].default_value = rough; b.inputs['Coat Weight'].default_value = coat; b.inputs['Coat Roughness'].default_value = .12
    if emit: b.inputs['Emission Color'].default_value = (*emit[0], 1); b.inputs['Emission Strength'].default_value = emit[1]
    if bump:
        c = t.nodes.new('ShaderNodeTexCoord'); mp = t.nodes.new('ShaderNodeMapping'); mp.inputs['Scale'].default_value = (1, 14, 1) if brushed else (1, 1, 1); n = t.nodes.new('ShaderNodeTexNoise'); n.inputs['Scale'].default_value = scale; n.inputs['Detail'].default_value = 5
        bp = t.nodes.new('ShaderNodeBump'); bp.inputs['Strength'].default_value = bump; bp.inputs['Distance'].default_value = .01
        t.links.new(c.outputs['Object'], mp.inputs[0]); t.links.new(mp.outputs[0], n.inputs[0]); t.links.new(n.outputs['Fac'], bp.inputs['Height']); t.links.new(bp.outputs[0], b.inputs['Normal'])
        r = t.nodes.new('ShaderNodeMapRange'); r.inputs[3].default_value = rough * .75; r.inputs[4].default_value = min(1, rough * 1.35); t.links.new(n.outputs['Fac'], r.inputs[0]); t.links.new(r.outputs[0], b.inputs['Roughness'])
    return m
def build(size, content, frame):
    bpy.ops.wm.read_factory_settings(use_empty=True); S = bpy.context.scene; random.seed(4)
    w, h = (1.5, 1.) if size == 's' else (3., 2.)
    enamel = mat('enamel', (.006, .082, .045), 0, .34, .10, 26, .8); brass = mat('brass', (.72, .46, .17), 1, .30, .10, 40, 0, None, True); steel = mat('steel', (.10, .30, .19), 0, .8, .25, 120); dark = mat('dark', (.02, .05, .035), .0, .6); gold = mat('gold', (1., .66, .20), 1, .20, .06, 20); paper = mat('paper', (.62, .80, .60), 0, .7, .1, 90); ink = mat('ink', (.02, .22, .12), 0, .6); band = mat('band', (.93, .90, .80), 0, .6); felt = mat('felt', (.06, .26, .16), 0, .95, .3, 200)
    def box(x, y, z, sx, sy, sz, m, bev=.012, parent=None, seg=3):
        bpy.ops.mesh.primitive_cube_add(size=1, location=(x, y, z)); o = bpy.context.object; o.scale = (sx, sy, sz); bpy.ops.object.transform_apply(location=False, scale=True); o.data.materials.append(m)
        if bev: b = o.modifiers.new('b', 'BEVEL'); b.width = min(bev, sx * .45, sy * .45, sz * .45); b.segments = seg; b.limit_method = 'NONE'
        for p in o.data.polygons: p.use_smooth = True
        if bev: o.modifiers.new('n', 'WEIGHTED_NORMAL')
        if parent: o.parent = parent; o.matrix_parent_inverse = parent.matrix_world.inverted()
        return o
    def cyl(x, y, z, r, d, m, axis='z', bev=.01, parent=None, v=64):
        bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=d, location=(x, y, z), vertices=v, rotation=(0, 0, 0) if axis == 'z' else (math.pi / 2, 0, 0)); o = bpy.context.object; o.data.materials.append(m)
        for p in o.data.polygons: p.use_smooth = len(p.vertices) == 4
        if bev: b = o.modifiers.new('b', 'BEVEL'); b.width = bev; b.segments = 3; b.angle_limit = .6
        if parent: o.parent = parent; o.matrix_parent_inverse = parent.matrix_world.inverted()
        return o
    # x right, y up, z towards the viewer. The wall face is z = 0; neighbours continue on every side so that tiles join.
    if size == 'b':
        box(0, 0, -.05, w - .016, h - .016, .1, enamel, .012); box(0, 0, -.16, 9, 9, .1, dark, 0)
        for sx in (-1, 1):
            for sy in (-1, 1): cyl(sx * (w / 2 - .11), sy * (h / 2 - .11), .004, .030, .03, brass, bev=.012)
    else:
        r = .040 if size == 's' else .055   # half width of the frame between two boxes
        for i in (-1, 0, 1):
            for j in (-1, 0, 1):
                cx, cy = i * w, j * h
                for q in (-1, 1): box(cx, cy + q * (h / 2 - r / 2), -.02, w + .02, r, .10, brass, .010); box(cx + q * (w / 2 - r / 2), cy, -.026, r, h, .10, brass, .010)
                if i or j: box(cx, cy, -.06, w - 2 * r - .02, h - 2 * r - .02, .08, enamel, .02)
        iw, ih, D = w - 2 * r, h - 2 * r, 1.05 if size == 's' else 1.4
        for q in (-1, 1): box(q * (iw / 2 + .02), 0, -D / 2, .04, ih + .08, D, steel, 0); box(0, q * (ih / 2 + .02), -D / 2, iw + .08, .04, D, steel if q > 0 else felt, 0)
        box(0, 0, -D, iw + .1, ih + .1, .04, steel, 0)
        a = frame / (F - 1); a = a * a * (3 - 2 * a) * math.radians(97)
        bpy.ops.object.empty_add(location=(-iw / 2 + .012, 0, -.02)); piv = bpy.context.object; bpy.context.view_layer.update()
        dw, dh = iw - .024, ih - .024
        box(0, 0, -.045, dw, dh, .07, enamel, .018, piv); inset = .10 if size == 's' else .15
        for q in (-1, 1): box(0, q * (dh / 2 - inset), -.006, dw - 2 * inset, .012, .016, brass, .004, piv); box(q * (dw / 2 - inset), 0, -.006, .012, dh - 2 * inset + .012, .016, brass, .004, piv)
        k = 1 if size == 's' else 1.5
        box(0, dh * .20, -.004, .40 * k, .17 * k, .024, brass, .010, piv); box(0, dh * .20, .006, .36 * k, .13 * k, .012, band, .004, piv)       # number plate
        for q in (-1, 1): cyl(q * .17 * k, -dh * .17, .0, .068 * k, .04, brass, bev=.012, parent=piv); cyl(q * .17 * k, -dh * .17 + .012 * k, .021, .014 * k, .006, dark, bev=0, parent=piv); box(q * .17 * k, -dh * .17 - .014 * k, .021, .010 * k, .042 * k, .006, dark, 0, piv)
        for q in (-1, 1): cyl(-iw / 2 + .004, q * dh * .30, .012, .022 * k, .15 * k, brass, axis='y', bev=.006)
        piv.rotation_euler = (0, -a, 0)
        z0, y0 = -.12, -ih / 2
        if frame and content == 'bars':
            L, B, Hh = (.40, .16, .115) if size == 's' else (.60, .24, .17); n0 = 3 if size == 's' else 4
            for lv in range(n0 if size == 's' else 5):
                for c in range(n0 - (lv % 2)):
                    for d in range(2):
                        o = box((c - (n0 - (lv % 2) - 1) / 2) * (L + .015) + random.uniform(-.006, .006), y0 + Hh / 2 + lv * (Hh + .003), z0 - .18 - d * .3, L, Hh, B * 1.2, gold, .016)
                        for v in o.data.vertices:
                            if v.co.y > 0: v.co.x *= .86; v.co.z *= .84
        if frame and content == 'coins':
            R, T = (.125, .034) if size == 's' else (.20, .05); hs = [7, 13, 10, 16, 6] if size == 's' else [9, 17, 12, 21, 14, 7]
            for i, n in enumerate(hs):
                x = (i - (len(hs) - 1) / 2) * R * 2.12
                for z in (0, 1):
                    for c in range(max(2, n - z * 3)): cyl(x + random.uniform(-.007, .007), y0 + T / 2 + c * T * 1.03, z0 - .16 - z * R * 2.1 + random.uniform(-.007, .007), R, T, gold, 'y', .006, v=48)
            o = cyl(iw * .30, y0 + R * 1.05, z0 + .02, R * 1.05, T, gold, bev=.007); o.rotation_euler = (-.28, 0, 0)
        if frame and content == 'notes':
            L, Hh, B = (.60, .10, .26) if size == 's' else (.86, .15, .36)
            for lv in range(5 if size == 's' else 7):
                for c in range(2 if size == 's' else 3):
                    if lv == (4 if size == 's' else 6) and c: continue
                    x = (c - (.5 if size == 's' else 1)) * (L + .03) + random.uniform(-.02, .02); y = y0 + Hh / 2 + lv * (Hh + .004); z = z0 - .22 + random.uniform(-.02, .02)
                    for s in range(6): box(x + random.uniform(-.004, .004), y + (s - 2.5) * Hh / 6, z, L, Hh / 6 * .93, B, paper if s % 2 else ink if False else paper, .003, seg=1)
                    box(x, y, z, L * .20, Hh * 1.03, B * 1.03, band, .003); box(x, y, z + B * .518, L * .10, Hh * .5, .002, ink, 0)
        if frame:
            l = bpy.data.lights.new('in', 'AREA'); l.energy = (13 if size == 's' else 46) * (1 if content != 'empty' else .55); l.color = (1, .86, .60); l.size = iw * .8; l.size_y = .1; l.shape = 'RECTANGLE'; o = bpy.data.objects.new('in', l); o.location = (0, ih / 2 - .03, -.30); o.rotation_euler = (math.radians(-90 - 12), 0, 0); S.collection.objects.link(o)
    def area(loc, rot, e, sx, sy, col):
        l = bpy.data.lights.new('a', 'AREA'); l.energy = e; l.color = col; l.shape = 'RECTANGLE'; l.size = sx; l.size_y = sy; o = bpy.data.objects.new('a', l); o.location = loc; o.rotation_euler = rot; S.collection.objects.link(o)
    su = bpy.data.lights.new('sun', 'SUN'); su.energy = 3.4; su.color = (1, .90, .72); su.angle = .05; o = bpy.data.objects.new('sun', su); o.rotation_euler = (math.radians(-38), math.radians(-40), 0); S.collection.objects.link(o)
    wd = bpy.data.worlds.new('w'); S.world = wd; wd.use_nodes = True; t = wd.node_tree; bg = t.nodes.get('Background') or t.nodes.new('ShaderNodeBackground'); ou = t.nodes.get('World Output') or t.nodes.new('ShaderNodeOutputWorld'); t.links.new(bg.outputs[0], ou.inputs[0])
    tc = t.nodes.new('ShaderNodeTexCoord'); wv = t.nodes.new('ShaderNodeTexWave'); wv.inputs['Scale'].default_value = 1.1; wv.inputs['Distortion'].default_value = 2.5; cr = t.nodes.new('ShaderNodeValToRGB'); cr.color_ramp.elements[0].color = (.10, .15, .12, 1); cr.color_ramp.elements[1].color = (1., .95, .82, 1); cr.color_ramp.elements[0].position = .25; t.links.new(tc.outputs['Generated'], wv.inputs[0]); t.links.new(wv.outputs['Fac'], cr.inputs[0]); t.links.new(cr.outputs[0], bg.inputs[0]); bg.inputs[1].default_value = .75
    cam = bpy.data.cameras.new('c'); cam.type = 'ORTHO'; cam.ortho_scale = w; co = bpy.data.objects.new('c', cam); co.location = (0, 0, 8); S.collection.objects.link(co); S.camera = co
    S.render.engine = 'CYCLES'; S.cycles.device = 'CPU'; S.cycles.samples = SPP; S.cycles.use_denoising = True; S.cycles.max_bounces = 5; S.cycles.sample_clamp_indirect = 4; S.render.resolution_x = round(w * 240 * SC); S.render.resolution_y = round(h * 240 * SC); S.render.resolution_percentage = 100
    S.view_settings.view_transform = 'AgX'; S.view_settings.look = 'AgX - Medium High Contrast'; S.view_settings.exposure = .55; S.render.image_settings.file_format = 'PNG'
for j in jobs:
    s, c, f = j.split(':'); p = f'{out}/{s}_{c}_{f}.png'; t0 = time.time(); build(s, c, int(f)); bpy.context.scene.render.filepath = os.path.abspath(p); bpy.ops.render.render(write_still=True); print('done', j, round(time.time() - t0, 1), flush=True)
