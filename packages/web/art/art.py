"""Pixel art for the app: the robots, the clock digits and the status icons.

Everything is drawn at "art pixel" resolution and exported with nearest-neighbour
scaling (1 art pixel = 3 CSS px). build_sprites.py writes the sheets the app loads.

The first six robots are the ones the design was approved with. The last four are
the roles the team has beyond those six, drawn the same way.
"""
from PIL import Image

CLEAR = 'CLEAR'
INK = '#1d1a2b'


def hexc(h, a=255):
    if isinstance(h, tuple):
        return h if len(h) == 4 else (h[0], h[1], h[2], 255)
    h = h.lstrip('#')
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)


def night_tone(col):
    r, g, b, a = col
    return (int(r * 0.46 + 8), int(g * 0.50 + 10), int(b * 0.74 + 26), a)


def night_tone_soft(col):
    r, g, b, a = col
    return (int(r * 0.66 + 8), int(g * 0.68 + 10), int(b * 0.86 + 22), a)


def den_tone(col):
    r, g, b, a = col
    return (int(r * 0.17 + 5), int(g * 0.19 + 9), int(b * 0.26 + 16), a)


class Cv:
    def __init__(s, w, h, bg=None):
        s.w, s.h = w, h
        s.im = Image.new('RGBA', (w, h), hexc(bg) if bg else (0, 0, 0, 0))
        s.p = s.im.load()
        s.tone = None

    def dot(s, x, y, c):
        if c is None:
            return
        if 0 <= x < s.w and 0 <= y < s.h:
            if c == CLEAR:
                s.p[x, y] = (0, 0, 0, 0)
            else:
                col = hexc(c)
                if s.tone:
                    col = s.tone(col)
                s.p[x, y] = col

    def rect(s, x, y, w, h, c):
        if c is None:
            return
        for yy in range(y, y + h):
            for xx in range(x, x + w):
                s.dot(xx, yy, c)

    def hl(s, x, y, w, c):
        s.rect(x, y, w, 1, c)

    def vl(s, x, y, h, c):
        s.rect(x, y, 1, h, c)

    def box(s, x, y, w, h, c):
        s.hl(x, y, w, c); s.hl(x, y + h - 1, w, c)
        s.vl(x, y, h, c); s.vl(x + w - 1, y, h, c)

    def rrect(s, x, y, w, h, fill, outline):
        if fill is not None:
            s.rect(x + 1, y + 1, w - 2, h - 2, fill)
        s.hl(x + 1, y, w - 2, outline); s.hl(x + 1, y + h - 1, w - 2, outline)
        s.vl(x, y + 1, h - 2, outline); s.vl(x + w - 1, y + 1, h - 2, outline)

    def spr(s, x, y, rows, pal):
        for j, row in enumerate(rows):
            for i, ch in enumerate(row):
                c = pal.get(ch)
                if c is not None:
                    s.dot(x + i, y + j, c)

    def get(s, x, y):
        return s.p[x, y]

    def shade(s, x, y, d):
        if 0 <= x < s.w and 0 <= y < s.h:
            r, g, b, a = s.p[x, y]
            if a:
                s.p[x, y] = (max(0, min(255, r + d[0])), max(0, min(255, g + d[1])),
                             max(0, min(255, b + d[2])), a)

    def blit(s, o, x, y, sx=0, sy=0, sw=None, sh=None):
        src = o.im if isinstance(o, Cv) else o
        sp = src.load()
        sw = sw if sw is not None else src.size[0] - sx
        sh = sh if sh is not None else src.size[1] - sy
        for j in range(sh):
            for i in range(sw):
                c = sp[sx + i, sy + j]
                if c[3] and 0 <= x + i < s.w and 0 <= y + j < s.h:
                    if c[3] == 255:
                        s.p[x + i, y + j] = c
                    else:
                        d = s.p[x + i, y + j]
                        a = c[3] / 255.0
                        s.p[x + i, y + j] = (int(c[0] * a + d[0] * (1 - a)), int(c[1] * a + d[1] * (1 - a)),
                                             int(c[2] * a + d[2] * (1 - a)), max(d[3], c[3]))

    def scaled(s, scale=3):
        return s.im.resize((s.w * scale, s.h * scale), Image.NEAREST)

    def save(s, path, scale=3):
        s.scaled(scale).save(path, optimize=True)


# --------------------------------------------------------------------------
# Robots
# --------------------------------------------------------------------------
ROLES = ['po', 'arch', 'des', 'deva', 'devb', 'qa', 'lead', 'rev', 'sec', 'rel']
STATES = ['work', 'wait', 'gate', 'done']
FW, FH = 20, 24

ROLE = {
    'po':   dict(body='#f2c14e', hi='#ffe08a', sh='#c9902e'),
    'arch': dict(body='#4f8fdd', hi='#86b8f5', sh='#2f62ab'),
    'des':  dict(body='#e86a92', hi='#f79ab6', sh='#b6406a'),
    'deva': dict(body='#46c2a0', hi='#86e3c6', sh='#2a8f77'),
    'devb': dict(body='#7d6fe0', hi='#a99df5', sh='#5247a8'),
    'qa':   dict(body='#f08a3c', hi='#ffb26b', sh='#bd5f1f'),
    'lead': dict(body='#9aa7c7', hi='#c9d3ea', sh='#6b7699'),
    'rev':  dict(body='#c95fd6', hi='#e59af0', sh='#93399f'),
    'sec':  dict(body='#e2574c', hi='#f58c84', sh='#a8352c'),
    'rel':  dict(body='#9ccc3d', hi='#c6ea7b', sh='#6f962a'),
}
EMISSIVE = {'eye', 'eye_hi', 'eye_alert', 'alert', 'alert_hi', 'bulb', 'bulb_hi'}


def role_tint(role):
    c = hexc(ROLE[role]['body'])
    m = float(max(c[0], c[1], c[2]))
    return (c[0] / m, c[1] / m, c[2] / m)


def den_role_tone(role):
    t = role_tint(role)

    def f(col):
        r, g, b, a = col
        return (int(r * (0.26 + 0.52 * t[0]) + 4), int(g * (0.26 + 0.52 * t[1]) + 6),
                int(b * (0.26 + 0.52 * t[2]) + 10), a)
    return f


def pal_color(role, tone=None, den=False):
    r = ROLE[role]
    p = dict(outline=INK, metal='#d7d9e0', metal_hi='#f4f1e8', metal_sh='#a9aec2', neck='#8a90a8', mouth='#8a90a8',
             visor='#2b2640', panel='#2b2640', eye='#7df0c8', eye_hi='#eafff7', eye_alert='#ffd166',
             eye_dim='#6f7591', alert='#ffd166', alert_hi='#fff3c4',
             body=r['body'], body_hi=r['hi'], body_sh=r['sh'], accent=r['sh'], accent2=r['hi'],
             bulb='#7df0c8', bulb_hi='#eafff7', leg='#8a90a8', foot=INK, hand='#d7d9e0')
    if role == 'po':
        p.update(hat='#2b2640', hat_hi='#55507a', hat_band='#d1495b', tie='#d1495b', tie_hi='#f0717f')
    if role == 'arch':
        p.update(hat='#ffd166', hat_hi='#fff3c4', hat_sh='#d99a2b')
    if role == 'des':
        p.update(hat='#6b2f7a', hat_hi='#9a57ab')
    if role == 'deva':
        p.update(hp='#2b2640', hp_hi='#8a90a8')
    if role == 'devb':
        p.update(hat='#2f3a66', hat_hi='#5a6ab0')
    if role == 'lead':
        p.update(hat='#2b2640', hat_hi='#8a90a8')
    if role == 'rev':
        p.update(hat='#2b2640', hat_hi='#55507a', hat_sh='#ffd166')
    if role == 'sec':
        p.update(hat='#d1495b', hat_hi='#f0717f', hat_sh='#4f8fdd')
    if role == 'rel':
        p.update(hat='#ffd166', hat_hi='#fff3c4')
    if den:
        p.update(eye='#39ff9c', eye_hi='#d6ffe9', bulb='#39ff9c', bulb_hi='#d6ffe9')
    out = {}
    for k, v in p.items():
        c = hexc(v)
        if tone and k not in EMISSIVE:
            c = tone(c)
        out[k] = c
    return out


def pal_mono(role, ink):
    i = hexc(ink)
    p = dict(outline=i, metal=None, metal_hi=None, metal_sh=None, neck=i, mouth=i,
             visor=i, panel=CLEAR, eye=CLEAR, eye_hi=CLEAR, eye_alert=CLEAR, eye_dim=None,
             alert=i, alert_hi=None, body=i, body_hi=None, body_sh=i, accent=i, accent2=i,
             bulb=i, bulb_hi=i, leg=i, foot=i, hand=i,
             hat=i, hat_hi=CLEAR, hat_band=CLEAR, hat_sh=i, tie=CLEAR, tie_hi=CLEAR, hp=i, hp_hi=i)
    return p


def robot(cv, ox, oy, role, state, frame, P):
    def D(x, y, k):
        cv.dot(ox + x, oy + y, P.get(k))

    def R(x, y, w, h, k):
        cv.rect(ox + x, oy + y, w, h, P.get(k))

    bob = 1 if (state == 'done' and frame == 1) else 0
    hy = bob
    ty = 14 + bob
    th = 21 - ty

    # legs and feet
    R(7, 21, 2, 2, 'leg'); R(11, 21, 2, 2, 'leg')
    R(6, 23, 3, 1, 'foot'); R(11, 23, 3, 1, 'foot')

    # torso
    cv.rrect(ox + 5, oy + ty, 10, th, P.get('body'), P.get('outline'))
    R(6, ty + 1, 7, 1, 'body_hi')
    R(13, ty + 1, 1, th - 2, 'body_sh'); R(6, 19, 8, 1, 'body_sh')
    if role == 'po':
        R(9, ty + 1, 2, 4, 'tie'); R(9, ty + 1, 2, 1, 'tie_hi')
    else:
        R(8, ty + 2, 4, 2, 'panel'); D(8, ty + 2, 'eye'); D(11, ty + 3, 'accent2')

    # arms
    def arm(side, dy):
        xo, xi = (3, 4) if side == 'L' else (16, 15)
        y0 = ty + 1 + dy
        for y in range(y0, y0 + 4):
            D(xo, y, 'outline'); D(xi, y, 'body_sh')
        D(xo, y0 + 4, 'outline'); D(xi, y0 + 4, 'hand')

    def arm_up(fr):
        D(4, ty + 1, 'body_sh'); D(3, ty + 1, 'outline')
        D(2, ty, 'body_sh'); D(1, ty, 'outline')
        D(2, ty - 1, 'body_sh'); D(1, ty - 1, 'outline')
        D(1, ty - 2, 'body_sh'); D(0, ty - 2, 'outline')
        D(1, ty - 3, 'body_sh'); D(0, ty - 3, 'outline')
        hx = 0 if fr == 0 else 1
        R(hx, ty - 5, 2, 2, 'hand')

    if state == 'work':
        arm('L', -1 if frame == 0 else 0); arm('R', 0 if frame == 0 else -1)
    elif state == 'gate':
        arm_up(frame); arm('R', 0)
    else:
        arm('L', 0); arm('R', 0)

    # neck + head
    R(8, 13 + bob, 4, 1, 'neck')
    cv.rrect(ox + 4, oy + 4 + hy, 12, 9, P.get('metal'), P.get('outline'))
    R(5, 5 + hy, 9, 1, 'metal_hi'); R(14, 6 + hy, 1, 6, 'metal_sh'); R(5, 11 + hy, 10, 1, 'metal_sh')
    ear = 'accent'
    if state == 'gate':
        ear = 'alert' if frame == 0 else 'alert_hi'
    R(3, 7 + hy, 1, 3, ear); R(16, 7 + hy, 1, 3, ear)
    R(6, 6 + hy, 8, 4, 'visor')
    D(8, 10 + hy, 'mouth'); D(10, 10 + hy, 'mouth')

    # eyes
    if role == 'qa':
        if state == 'work':
            R(8, 6 + hy, 4, 4, 'eye'); R(8, 6 + hy, 2, 1, 'eye_hi'); D(8, 7 + hy, 'eye_hi')
        elif state == 'wait':
            R(8 + frame, 8 + hy, 4, 2, 'eye')
        elif state == 'gate':
            R(8, 6 + hy, 4, 4, 'eye_alert'); D(8, 6 + hy, 'alert_hi')
        else:
            R(8, 8 + hy, 4, 1, 'eye_dim')
    else:
        for ex in (7, 11):
            if state == 'work':
                R(ex, 7 + hy, 2, 2, 'eye'); D(ex, 7 + hy, 'eye_hi')
            elif state == 'wait':
                R(ex + frame, 8 + hy, 2, 1, 'eye')
            elif state == 'gate':
                R(ex, 6 + hy, 2, 3, 'eye_alert')
            else:
                R(ex, 8 + hy, 2, 1, 'eye_dim')

    # headgear
    if role == 'qa':
        R(9, 3 + hy, 2, 1, 'neck')
        b = 'bulb'
        if state == 'gate':
            b = 'alert' if frame == 0 else 'alert_hi'
        if state == 'done':
            b = 'eye_dim'
        D(9, 0 + hy, 'outline'); D(10, 0 + hy, 'outline')
        D(8, 1 + hy, 'outline'); D(11, 1 + hy, 'outline'); D(8, 2 + hy, 'outline'); D(11, 2 + hy, 'outline')
        R(9, 1 + hy, 2, 2, b)
        if state in ('work', 'wait'):
            D(9, 1 + hy, 'bulb_hi')
    elif role == 'po':
        R(6, 0 + hy, 8, 3, 'hat'); R(6, 2 + hy, 8, 1, 'hat_band'); R(4, 3 + hy, 12, 1, 'hat')
        R(7, 0 + hy, 3, 1, 'hat_hi')
    elif role == 'arch':
        R(7, 0 + hy, 6, 1, 'outline')
        R(6, 1 + hy, 8, 1, 'hat'); D(5, 1 + hy, 'outline'); D(14, 1 + hy, 'outline')
        R(5, 2 + hy, 10, 1, 'hat'); D(4, 2 + hy, 'outline'); D(15, 2 + hy, 'outline')
        R(4, 3 + hy, 12, 1, 'hat'); D(3, 3 + hy, 'outline'); D(16, 3 + hy, 'outline')
        R(3, 4 + hy, 14, 1, 'hat_sh'); D(2, 4 + hy, 'outline'); D(17, 4 + hy, 'outline')
        R(9, 1 + hy, 2, 3, 'hat_hi')
    elif role == 'des':
        D(10, 0 + hy, 'hat')
        R(6, 1 + hy, 7, 1, 'hat'); R(4, 2 + hy, 10, 1, 'hat'); R(3, 3 + hy, 12, 1, 'hat')
        R(6, 1 + hy, 3, 1, 'hat_hi'); R(4, 2 + hy, 2, 1, 'hat_hi')
    elif role == 'deva':
        R(5, 2 + hy, 10, 1, 'hp'); D(4, 3 + hy, 'hp'); D(15, 3 + hy, 'hp')
        R(3, 4 + hy, 1, 2, 'hp'); R(16, 4 + hy, 1, 2, 'hp')
        R(2, 6 + hy, 2, 5, 'hp'); R(16, 6 + hy, 2, 5, 'hp')
        D(2, 8 + hy, 'hp_hi'); D(17, 8 + hy, 'hp_hi'); R(6, 2 + hy, 3, 1, 'hp_hi')
    elif role == 'devb':
        R(9, 0 + hy, 2, 1, 'hat_hi')
        R(7, 1 + hy, 6, 1, 'hat'); R(5, 2 + hy, 10, 1, 'hat'); R(4, 3 + hy, 12, 1, 'hat')
        R(4, 4 + hy, 12, 1, 'hat_hi')
    elif role == 'lead':
        # two aerials leaning apart, over a headband
        R(4, 0 + hy, 2, 1, 'bulb'); R(14, 0 + hy, 2, 1, 'bulb')
        D(6, 1 + hy, 'outline'); D(7, 2 + hy, 'outline')
        D(13, 1 + hy, 'outline'); D(12, 2 + hy, 'outline')
        R(5, 3 + hy, 10, 1, 'hat')
    elif role == 'rev':
        # a flat board cap with its tassel hanging on one side
        R(3, 1 + hy, 14, 1, 'hat')
        R(6, 2 + hy, 8, 2, 'hat')
        D(16, 2 + hy, 'hat_sh'); D(16, 3 + hy, 'hat_sh')
    elif role == 'sec':
        # a light bar: two lamps on a rail
        R(5, 0 + hy, 3, 2, 'hat'); R(12, 0 + hy, 3, 2, 'hat_sh')
        R(4, 2 + hy, 12, 1, 'outline')
        R(6, 3 + hy, 8, 1, 'hat')
    elif role == 'rel':
        # a flag on a short pole
        R(8, 0 + hy, 1, 4, 'outline')
        R(9, 0 + hy, 5, 3, 'hat'); D(13, 1 + hy, CLEAR)
        R(6, 3 + hy, 8, 1, 'outline')


def robot_sheet(mode='color', ink='#b9f08a'):
    cv = Cv(FW * 8, FH * len(ROLES))
    for r, role in enumerate(ROLES):
        if mode == 'color':
            P = pal_color(role)
        elif mode == 'night':
            P = pal_color(role, night_tone_soft)
        elif mode == 'den':
            P = pal_color(role, den_role_tone(role), den=True)
        else:
            P = pal_mono(role, ink)
        for si, st in enumerate(STATES):
            for f in (0, 1):
                robot(cv, (si * 2 + f) * FW, r * FH, role, st, f, P)
    return cv


# --------------------------------------------------------------------------
# Clock digits and status icons
# --------------------------------------------------------------------------
SEG = {'a': (1, 0, 6, 2), 'f': (0, 1, 2, 6), 'b': (6, 1, 2, 6), 'g': (1, 6, 6, 2),
       'e': (0, 7, 2, 6), 'c': (6, 7, 2, 6), 'd': (1, 12, 6, 2)}
DIG = {0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg',
       9: 'abfgcd'}


def digits(ink='#b9f08a'):
    cv = Cv(10 * 12, 16)
    for n in range(10):
        for sname in DIG[n]:
            x, y, w, h = SEG[sname]
            cv.rect(n * 10 + 1 + x, 1 + y, w, h, ink)
        # notch the joints so segments read separately
        for (x, y) in ((0, 0), (7, 0), (0, 13), (7, 13)):
            cv.dot(n * 10 + 1 + x, 1 + y, CLEAR)
    cv.rect(10 * 10 + 4, 5, 2, 2, ink); cv.rect(10 * 10 + 4, 10, 2, 2, ink)
    return cv


LCD_ICONS = {
    'link': [
        "........###",
        "........###",
        ".......####",
        ".....##....",
        "#####......",
        "###........",
        "#####......",
        ".....##....",
        ".......####",
        "........###",
        "........###",
    ],
    'chip': [
        "..#.#.#.#..",
        ".#########.",
        "##.......##",
        ".#.#####.#.",
        "##.#####.##",
        ".#.#####.#.",
        "##.#####.##",
        ".#.#####.#.",
        "##.......##",
        ".#########.",
        "..#.#.#.#..",
    ],
    'bell': [
        ".....#.....",
        "....###....",
        "...#####...",
        "..#######..",
        "..#######..",
        "..#######..",
        "..#######..",
        ".#########.",
        "###########",
        "...........",
        "....###....",
    ],
    'moon': [
        "....####...",
        "..####.....",
        ".####......",
        ".###.......",
        "####.......",
        "####.......",
        "####.......",
        ".####......",
        ".#####...#.",
        "..########.",
        "....####...",
    ],
    # The two below are for the app's own screens: what the harness found when it checked something itself.
    'ok': [
        "...........",
        ".........##",
        "........###",
        ".......###.",
        "##....###..",
        "###..###...",
        ".######....",
        "..####.....",
        "...##......",
        "...........",
        "...........",
    ],
    'no': [
        "...........",
        ".##.....##.",
        ".###...###.",
        "..###.###..",
        "...#####...",
        "....###....",
        "...#####...",
        "..###.###..",
        ".###...###.",
        ".##.....##.",
        "...........",
    ],
}


def lcd_icons(ink='#b9f08a'):
    names = ['link', 'chip', 'bell', 'moon', 'ok', 'no']
    cv = Cv(12 * len(names), 12)
    for i, n in enumerate(names):
        cv.spr(i * 12, 0, LCD_ICONS[n], {'#': ink})
    return cv


def app_icon(size, ink='#b9f08a', bg='#020402'):
    """The home-screen icon: one robot's head on the night background, as large as whole art pixels allow."""
    fr = Cv(FW, FH)
    robot(fr, 0, 0, 'deva', 'work', 0, pal_mono('deva', ink))
    head = fr.im.crop((1, 1, 19, 14))
    scale = max(1, int(size * 0.72) // head.size[0])
    big = head.resize((head.size[0] * scale, head.size[1] * scale), Image.NEAREST)
    im = Image.new('RGBA', (size, size), hexc(bg))
    im.alpha_composite(big, ((size - big.size[0]) // 2, (size - big.size[1]) // 2))
    return im.convert('RGB')
