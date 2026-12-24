# Bestzug

Schachanalyse im Browser: Screenshot hochladen, Stellung wird digital aufgestellt, Stockfish 19 nennt den besten Zug.
Statische Seite ohne Server, ohne API-Key und ohne Build-Schritt.

Lokal starten: `python3 -m http.server` im Projektordner, dann `http://localhost:8000` öffnen.

- `vision.js` findet das Brett und erkennt die Figuren mit einem kleinen neuronalen Netz (`data/figuren-netz.json`)
- `engine.js` steuert Stockfish im Web Worker
- `app.js` enthält Brett, Analyse, Spielen und Training

## Lizenzen

Das Projekt steht unter GPLv3, weil es Stockfish ausliefert (siehe `engine/COPYING.txt`).
Stockfish.js: https://github.com/nmrugg/stockfish.js. chess.js: BSD-2-Clause (`lib/chess-LICENSE.txt`).
Figuren: Colin M. L. Burnett, GPLv2+. Schriften: Alegreya und Alegreya Sans, SIL OFL.
Das Erkennungsnetz wurde mit synthetischen Bildern aus den Figurensätzen von lichess.org trainiert, von denen einige nur nicht-kommerziell nutzbar sind.

## Fotos echter Bretter

Findet die App kein digitales Brett, liest das Modell ChessQ V6 Lite das Foto direkt im Browser (rund 36 MB Modell und 15 MB Laufzeit, geladen erst beim ersten Foto).
Gemessen auf den 50 Fotos von ChessQ Test, ganze Bilder ohne Zuschnitt: 32 Stellungen vollständig richtig, 42 mit höchstens einem falschen Feld, 98,8 % der Felder richtig.

Lizenzen: ChessQ V6 Lite von Joël Seytre steht unter PolyForm Noncommercial 1.0.0, also **nur für nichtkommerzielle Nutzung** (`foto/chessq-LICENSE.txt`, `foto/chessq-NOTICE.txt`).
Der enthaltene DINOv2-Encoder steht unter Apache 2.0 (`foto/dinov2-LICENSE.txt`), ONNX Runtime Web unter MIT (`foto/onnxruntime-LICENSE.txt`).
