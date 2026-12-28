# Third-party notices

## israeliWeather2day

Source: https://github.com/Amir-Yu/israeliWeather2day

Parts of `src/nowcast.js` (radar image → grid, motion tracking, trace-back forecast, IMS time parsing,
radar bounds) and `src/png.js` (PNG decoder) are adapted from `ha-addon/israeli_weather/app/js/nowcast.js`
and `ha-addon/israeli_weather/app/tools/nowcast-core.js` of that project. The test fixtures in
`test/fixtures/` (IMS radar frames and IMS JSON responses) are copied from its `tests/fixtures/`.

```
MIT License

Copyright (c) 2026 Amir-Yu

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## qrcode (npm)

https://github.com/soldair/node-qrcode — MIT License, used as a dependency (installed from npm).

## Leaflet (npm)

https://leafletjs.com — BSD 2-Clause License, Copyright (c) 2010-2023 Volodymyr Agafonkin, (c) 2010-2011 CloudMade.
Node serves the browser files from `node_modules/leaflet/dist`. The Worker build copies them to
`/vendor/` along with the license at `/vendor/leaflet.LICENSE.txt`.

## Map data

Base map tiles © OpenStreetMap contributors (https://www.openstreetmap.org/copyright), ODbL.
