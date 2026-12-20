# room3d

Transforme la photo d'une pièce en modèle 3D modifiable : sol, murs, portes, fenêtres et meubles.
Tout est calculé dans le navigateur, la photo ne quitte pas l'appareil.

**Essayer : https://sebastienpaviot.github.io/room3d/** (environ 145 Mo à télécharger la première fois)

## Lancer en local

```
python serve.py 8791
```

Puis ouvrir http://localhost:8791. L'option `--lan` rend la page accessible aux appareils du réseau local.
En `http://` sur le réseau local, la photo s'importe, mais WebGPU, le cache des modèles et le calcul
multicœur sont désactivés par le navigateur : il faut du `https://` pour la pleine vitesse.

## Fonctionnement

1. **Reconnaissance** (`js/worker.js`) : DETR panoptic découpe murs, sol, plafond, portes, fenêtres et meubles.
2. **Profondeur** : Depth Anything 3 Small donne la profondeur et le champ de vision de la caméra.
3. **Géométrie** (`js/recon.js`, sans dépendance) : le sol donne la verticale, les murs donnent les axes,
   chaque meuble reçoit une boîte orientée.
4. **Échelle** : l'IA ne donne pas de mètres. On les déduit de tailles usuelles (porte, plafond, table…),
   puis l'utilisateur corrige avec une vraie mesure.
5. **Affichage** (`js/build.js`, `js/app.js`) : meubles génériques Three.js, export `.glb`.

## Limites

- Une seule photo : ce qui est caché ou hors champ n'est pas reconstruit, les murs non vus sont supposés.
- Pièces rectangulaires seulement, un mur par direction.
- Les objets très masqués ne sont pas reconnus.

## Tests

```
python tests/dump.py tests/room.png sortie      # modèles -> fichiers bruts
node tests/recon.test.mjs sortie tests/room.json
```

`tests/room.png` est une image de synthèse aux dimensions connues, produite par `tests/make_room.py` (Blender).

## Composants tiers

Leurs licences sont dans `vendor/*/LICENSE` et `models/LICENSE`.

- Three.js 0.187 (MIT), ONNX Runtime Web 1.31.1 (MIT)
- [Depth Anything 3 Small, 8 bits](https://huggingface.co/en970/depth-anything-v3-small-onnx) (Apache 2.0)
- [DETR ResNet-50 panoptic, 16 bits](https://huggingface.co/Xenova/detr-resnet-50-panoptic) (Apache 2.0)
