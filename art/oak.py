# blender -b -P art/oak.py -- out.png width height samples [hero|close]
import bpy, math, random, sys
from mathutils import Vector, noise
out, W, H, S, shot = (sys.argv[sys.argv.index('--') + 1:] + ['hero'])[:5]
W, H, S = int(W), int(H), int(S)
random.seed(7)
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'
p = bpy.context.preferences.addons['cycles'].preferences
for kind in ('OPTIX', 'CUDA'):
    try:
        p.compute_device_type = kind; p.get_devices()
        for d in p.devices: d.use = d.type == kind
        sc.cycles.device = 'GPU'; break
    except Exception: pass
sc.cycles.samples = S; sc.cycles.use_denoising = True
sc.render.resolution_x, sc.render.resolution_y = W, H
sc.view_settings.view_transform = 'AgX'; sc.view_settings.look = 'AgX - Medium High Contrast'
sc.render.filepath = out

def mat(name, c1, c2, scale=(6, 6, 1.2), rough=.9, bump=.5):
    m = bpy.data.materials.new(name); m.use_nodes = True
    n, l = m.node_tree.nodes, m.node_tree.links
    b = n['Principled BSDF']; b.inputs['Roughness'].default_value = rough
    tc = n.new('ShaderNodeTexCoord'); mp = n.new('ShaderNodeMapping'); mp.inputs['Scale'].default_value = scale
    t = n.new('ShaderNodeTexNoise'); t.inputs['Scale'].default_value = 3; t.inputs['Detail'].default_value = 12; t.inputs['Roughness'].default_value = .65
    r = n.new('ShaderNodeValToRGB'); r.color_ramp.elements[0].position = .35; r.color_ramp.elements[1].position = .7
    r.color_ramp.elements[0].color = (*c1, 1); r.color_ramp.elements[1].color = (*c2, 1)
    bp = n.new('ShaderNodeBump'); bp.inputs['Strength'].default_value = bump; bp.inputs['Distance'].default_value = .05
    l.new(tc.outputs['Object'], mp.inputs[0]); l.new(mp.outputs[0], t.inputs['Vector'])
    l.new(t.outputs['Fac'], r.inputs[0]); l.new(r.outputs[0], b.inputs['Base Color'])
    l.new(t.outputs['Fac'], bp.inputs['Height']); l.new(bp.outputs[0], b.inputs['Normal'])
    return m

bark = mat('bark', (.018, .012, .009), (.16, .115, .08))
wood = mat('wood', (.22, .085, .025), (.55, .26, .09), (9, 9, .7), .7)
paper = mat('paper', (.62, .52, .38), (.82, .74, .6), (5, 5, 5), .85, .15)
string = mat('string', (.45, .1, .03), (.6, .16, .05), rough=.7)
soil = mat('soil', (.02, .014, .008), (.08, .05, .025), (2, 2, 2))
leafs = [mat('leaf%d' % i, a, b, (4, 4, 4), .7, .1) for i, (a, b) in enumerate([((.14, .045, .012), (.32, .1, .025)), ((.09, .045, .015), (.2, .11, .035)), ((.2, .09, .02), (.38, .19, .045))])]

# bark and cut wood blend by a vertex value, so the edge has no saw teeth
both = bpy.data.materials.new('both'); both.use_nodes = True
def copy_into(src, nt):
    m = {}
    for a in src.node_tree.nodes:
        if a.type == 'OUTPUT_MATERIAL': continue
        b = nt.nodes.new(a.bl_idname); m[a.name] = b
        if a.type == 'VALTORGB':
            for e, f in zip(a.color_ramp.elements, b.color_ramp.elements): f.position = e.position; f.color = e.color
        for x, y in zip(a.inputs, b.inputs):
            if hasattr(x, 'default_value'): y.default_value = x.default_value
    for l in src.node_tree.links:
        if l.to_node.name in m:
            nt.links.new(m[l.from_node.name].outputs[l.from_socket.identifier] if l.from_socket.identifier in m[l.from_node.name].outputs else m[l.from_node.name].outputs[l.from_socket.name], m[l.to_node.name].inputs[l.to_socket.name])
    return next(v for v in m.values() if v.type == 'BSDF_PRINCIPLED')
nt = both.node_tree; nt.nodes.clear()
s1, s2 = copy_into(bark, nt), copy_into(wood, nt)
at = nt.nodes.new('ShaderNodeAttribute'); at.attribute_name = 'cut'
ms = nt.nodes.new('ShaderNodeMixShader'); mo = nt.nodes.new('ShaderNodeOutputMaterial')
nt.links.new(at.outputs['Fac'], ms.inputs[0]); nt.links.new(s1.outputs[0], ms.inputs[1]); nt.links.new(s2.outputs[0], ms.inputs[2]); nt.links.new(ms.outputs[0], mo.inputs[0])

HZ, HW, HH = 1.75, .42, .72   # hollow centre, half width, half height
def trunk(x, y, r, h, seed, hollow=False, nu=420, nv=420):
    vs, fs, inner = [], [], []
    for j in range(nv + 1):
        z = h * j / nv
        flare = 1 + .95 * math.exp(-z / .38) + .18 * math.exp(-z / 1.4)
        for i in range(nu):
            a = 2 * math.pi * i / nu
            tw = a + .12 * z
            v = Vector((math.cos(tw) * 2.2, math.sin(tw) * 2.2, z * .55 + seed))
            lump = noise.noise(v) * .16
            root = max(0, math.cos(tw * 6 + seed + noise.noise(v) * 2)) * .5 * math.exp(-z / .35)
            ridge = abs(noise.noise(Vector((math.cos(tw) * 11, math.sin(tw) * 11, z * 1.5 + seed)))) * .2
            fine = noise.noise(Vector((math.cos(tw) * 34, math.sin(tw) * 34, z * 7))) * .03
            rad = r * (flare + lump + root - ridge + fine)
            dig = 0
            if hollow:
                d = ((a - 1.5 * math.pi + math.pi) % (2 * math.pi)) - math.pi
                px = d * r
                ez = (z - HZ) / HH
                e = math.sqrt((px / (HW * (1 - .22 * ez))) ** 2 + ez ** 2) + noise.noise(Vector((d * 5, z * 4, 3))) * .1
                if e < 1.35: rad += .1 * r * math.exp(-((e - 1.1) / .13) ** 2)
                if e < 1: t = min(1, (1 - e) / .3); dig = t * t * (3 - 2 * t)
                rad -= r * .98 * dig
            cx = x + .1 * math.sin(z * .5 + seed)
            vs.append((cx + math.cos(a) * rad, y + math.sin(a) * rad, z))
            inner.append(min(1, dig * 6))
    for j in range(nv):
        for i in range(nu):
            k = (i + 1) % nu
            fs.append((j * nu + i, j * nu + k, (j + 1) * nu + k, (j + 1) * nu + i))
    me = bpy.data.meshes.new('trunk'); me.from_pydata(vs, [], fs)
    me.materials.append(both if hollow else bark)
    me.attributes.new('cut', 'FLOAT', 'POINT').data.foreach_set('value', inner)
    for f in me.polygons: f.use_smooth = True
    o = bpy.data.objects.new('trunk', me); sc.collection.objects.link(o); return o

TX = 1.75
trunk(TX, 0, .95, 6.5, 2.3, True, 900, 900)
for i in range(26):
    y = random.uniform(5, 26); x = random.uniform(-1, 1) * (3 + y * .75)
    if abs(x - TX) < 1.6 and y < 9: continue
    trunk(x, y, random.uniform(.16, .46), 13, i * 3.1, False, 60, 90)

# ground
n = 200; vs = []; fs = []
for j in range(n):
    for i in range(n):
        x, y = -20 + 40 * i / n, -8 + 42 * j / n
        vs.append((x, y, noise.noise(Vector((x * .35, y * .35, 0))) * .22 + noise.noise(Vector((x * 2, y * 2, 4))) * .04))
fs = [(j * n + i, j * n + i + 1, (j + 1) * n + i + 1, (j + 1) * n + i) for j in range(n - 1) for i in range(n - 1)]
me = bpy.data.meshes.new('ground'); me.from_pydata(vs, [], fs); me.materials.append(soil)
sc.collection.objects.link(bpy.data.objects.new('ground', me))
# fallen leaves
for m in leafs:
    vs, fs = [], []
    for _ in range(9000):
        y = -6 + 22 * random.random() ** 1.4; x = random.uniform(-1, 1) * (5 + max(0, y))
        z = noise.noise(Vector((x * .35, y * .35, 0))) * .22 + noise.noise(Vector((x * 2, y * 2, 4))) * .04 + random.uniform(.01, .06)
        a = random.uniform(0, 6.3); L = random.uniform(.05, .1); c, s = math.cos(a), math.sin(a); t = [random.uniform(-.03, .04) for _ in range(6)]
        k = len(vs)
        for q, (u, v) in enumerate([(-1, 0), (-.3, .45), (.45, .38), (1, 0), (.45, -.38), (-.3, -.45)]):
            vs.append((x + (u * c - v * s) * L, y + (u * s + v * c) * L, z + t[q]))
        fs.append(tuple(range(k, k + 6)))
    me = bpy.data.meshes.new('leaves'); me.from_pydata(vs, [], fs); me.materials.append(m)
    sc.collection.objects.link(bpy.data.objects.new('leaves', me))

# identical parcels in the hollow
def parcel(x, y, z, rot, s=1.0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(x, y, z), rotation=(0, 0, rot)); o = bpy.context.object
    o.scale = (.25 * s, .17 * s, .12 * s); o.data.materials.append(paper)
    b = o.modifiers.new('b', 'BEVEL'); b.width = .012; b.segments = 3
    for sc_ in ((.03 * s, .176 * s, .126 * s), (.256 * s, .022 * s, .126 * s)):
        bpy.ops.mesh.primitive_cube_add(size=1, location=(x, y, z), rotation=(0, 0, rot)); q = bpy.context.object
        q.scale = sc_; q.data.materials.append(string)
base = HZ - HH + .2
bpy.ops.mesh.primitive_cylinder_add(radius=.5, depth=.1, location=(TX, -.5, base - .05)); bpy.context.object.data.materials.append(wood)
for r_, (row, cnt) in enumerate([(0, 3), (1, 3), (2, 2), (3, 1)]):
    for i in range(cnt):
        parcel(TX + (i - (cnt - 1) / 2) * .26 + random.uniform(-.012, .012), -.6 + random.uniform(-.03, .03), base + .06 + row * .122, random.uniform(-.16, .16))

def light(kind, loc, energy, color, size=1, target=None):
    d = bpy.data.lights.new('l', kind); d.energy = energy; d.color = color
    if kind == 'AREA': d.size = size
    elif kind == 'POINT': d.shadow_soft_size = size
    o = bpy.data.objects.new('l', d); o.location = loc; sc.collection.objects.link(o)
    if target: o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
light('POINT', (TX, -.42, HZ + .42), 26, (1, .5, .2), .09)
light('POINT', (TX, -1.25, HZ + .1), 11, (1, .5, .22), .25)
light('AREA', (-7, 7, 8), 1500, (.62, .74, .8), 6, (TX, 0, 2))
light('AREA', (-4, -7, 5), 170, (.6, .7, .78), 5, (TX, 0, 2))
w = bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True
w.node_tree.nodes['Background'].inputs[0].default_value = (.36, .44, .46, 1); w.node_tree.nodes['Background'].inputs[1].default_value = .42
# distance mist, cheap and noise-free
sc.view_layers[0].use_pass_mist = True
w.mist_settings.start = 7; w.mist_settings.depth = 26; w.mist_settings.falloff = 'LINEAR'
sc.use_nodes = True; nt = sc.node_tree; nt.nodes.clear()
rl = nt.nodes.new('CompositorNodeRLayers'); mx = nt.nodes.new('CompositorNodeMixRGB'); co = nt.nodes.new('CompositorNodeComposite')
mx.inputs[2].default_value = (.17, .215, .22, 1)
gl = nt.nodes.new('CompositorNodeGlare'); gl.glare_type = 'FOG_GLOW'; gl.threshold = 1.2; gl.size = 8; gl.mix = -.6
nt.links.new(rl.outputs['Mist'], mx.inputs[0]); nt.links.new(rl.outputs['Image'], mx.inputs[1]); nt.links.new(mx.outputs[0], gl.inputs[0]); nt.links.new(gl.outputs[0], co.inputs[0])

cam = bpy.data.cameras.new('c'); co_ = bpy.data.objects.new('c', cam); sc.collection.objects.link(co_); sc.camera = co_
if shot == 'close':
    co_.location = (TX - .5, -4.2, 1.95); look = Vector((TX - .02, 0, 1.7)); cam.lens = 58
else:
    co_.location = (-.3, -7.6, 1.55); look = Vector((-.15, 0, 1.95)); cam.lens = 34
co_.rotation_euler = (look - co_.location).to_track_quat('-Z', 'Y').to_euler()
cam.dof.use_dof = True; cam.dof.focus_distance = (Vector((TX, -.8, HZ)) - co_.location).length; cam.dof.aperture_fstop = 2.8 if shot == 'hero' else 5
bpy.ops.render.render(write_still=True)
