"""Draw the phone monitor's sprite sheets and its home-screen icons.

    python3 build_sprites.py

Writes the sheets to ../src/monitor/assets at 3x (1 art pixel = 3 CSS px, which is
what the page expects) and the icons to ../public. Needs Pillow: pip install pillow
"""
import os
from art import robot_sheet, digits, lcd_icons, app_icon

here = os.path.dirname(os.path.abspath(__file__))
sheets = os.path.join(here, '..', 'src', 'monitor', 'assets')
public = os.path.join(here, '..', 'public')
os.makedirs(sheets, exist_ok=True)
os.makedirs(public, exist_ok=True)

robot_sheet('mono').save(os.path.join(sheets, 'robots_mono.png'), 3)   # one-colour LCD robots
robot_sheet('den').save(os.path.join(sheets, 'robots_den.png'), 3)     # role-coloured robots for Overclock
digits().save(os.path.join(sheets, 'digits.png'), 3)                   # seven-segment clock digits
lcd_icons().save(os.path.join(sheets, 'lcd_icons.png'), 3)             # status-row icons
for size in (180, 192, 512):
    app_icon(size).save(os.path.join(public, 'monitor-icon-%d.png' % size), optimize=True)
print('wrote', os.path.normpath(sheets), 'and', os.path.normpath(public))
