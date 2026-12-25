# React Bits

`SpotlightCard`, `ShinyText`, `Counter` and `StarBorder` here are adapted from [React Bits](https://github.com/DavidHDev/react-bits), TS-CSS flavor, fetched on 2026-12-24. None of the four registry files listed a dependency.

| Component | Source | Changes |
| --- | --- | --- |
| `SpotlightCard` | `https://reactbits.dev/r/SpotlightCard-TS-CSS.json` | Only the pointer-following light is kept. The themes, other options, grain, border glow, canvas colour parsing and animation loop are removed. It lights the upload card, the placeholder card and Home's two empty cards. |
| `ShinyText` | `https://reactbits.dev/r/ShinyText-TS-CSS.json` | Only the sweeping band is kept, on the "Reading your résumé" line. The other options and the animation loop are removed. |
| `Counter` | `https://reactbits.dev/r/Counter-TS-CSS.json` | Only rolling digit columns are kept, for the board's and Home's counts and the answers form's. It is plain text at rest and rolls with a CSS animation under 400ms with no overshoot. The spring engine, formatting options, motion blur, mask, intro spin and observers are removed. |
| `StarBorder` | `https://reactbits.dev/r/StarBorder-TS-CSS.json` | Only the light travelling around a border is kept, as one CSS gradient over the card being submitted. The canvas, themes, trail, sparkle, pulses, pointer handling and options are removed. |

The colours are the app's tokens. All four hold still or are off under reduced motion, and the light effects are off with more contrast.

The license below covers these four components.

MIT + Commons Clause License Condition v1.0

Copyright (c) 2026 David Haz

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, and distribute the Software **as part of an application, website, or product**, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

### Commons Clause Restriction

You may use this Software, including for any commercial purpose, **so long as you do not sell, sublicense, or redistribute the components themselves-whether alone, in a bundle, or as a ported version.**

The same restriction covers the React Bits tools (Background Studio, Texture Lab, Shape Magic, Center Stage, Sound Lab and any tools added later) and the sounds in the sound library. **You may not sell, sublicense, or redistribute the tools or the sounds themselves, or offer the tools or a substantially similar copy of them as a hosted service-whether alone, in a bundle, or as a ported version.**

What you make with the tools is yours to use. You can use exported code, images, videos, and audio files in any personal or commercial application, website, or product, including paid ones. **You may not sell or redistribute the exports on their own, either individually or as the product itself, such as a sound, texture, background, or template pack.**

### No Warranty

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
