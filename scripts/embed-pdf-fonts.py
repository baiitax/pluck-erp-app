#!/usr/bin/env python3
"""Regenerate src/lib/pdf/fonts-data.json (base64 brand fonts for Workers).

Cloudflare workerd has no readable app filesystem, so the PDF engine cannot
read the .ttf files from disk there. fonts.ts falls back to these embedded
copies. Run after replacing any file in src/lib/pdf/fonts/.
"""
import base64, json, os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONTS = {
    'PlusJakartaSans-Regular': 'PlusJakartaSans-Regular.ttf',
    'PlusJakartaSans-SemiBold': 'PlusJakartaSans-SemiBold.ttf',
    'PlusJakartaSans-Bold': 'PlusJakartaSans-Bold.ttf',
    'JetBrainsMono-Regular': 'JetBrainsMono-Regular.ttf',
    'JetBrainsMono-Medium': 'JetBrainsMono-Medium.ttf',
    'JetBrainsMono-Bold': 'JetBrainsMono-Bold.ttf',
}
data = {}
for key, name in FONTS.items():
    with open(os.path.join(ROOT, 'src/lib/pdf/fonts', name), 'rb') as fh:
        data[key] = base64.b64encode(fh.read()).decode()
out = os.path.join(ROOT, 'src/lib/pdf/fonts-data.json')
with open(out, 'w') as fh:
    json.dump(data, fh)
print(f'wrote {out} ({os.path.getsize(out)} bytes)')
