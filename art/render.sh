# Renders both page pictures and exports WebP. Needs Blender 4.3 and Pillow.
set -e
B="C:/Program Files/Blender Foundation/Blender 4.3/blender.exe"; R="$(pwd -W)/build"
"$B" -b -P art/oak.py -- "$R/hero.png" 2400 1350 128 hero 2>&1 | grep -E "Error" || true
"$B" -b -P art/oak.py -- "$R/close.png" 2000 1200 128 close 2>&1 | grep -E "Error" || true
python -c "
from PIL import Image
for n in ('hero','close'):
    im=Image.open(f'build/{n}.png').convert('RGB')
    im.save(f'web/public/{n}.webp',quality=82)
    im.resize((1200,int(1200*im.height/im.width)),Image.LANCZOS).save(f'web/public/{n}-1200.webp',quality=80)
"
