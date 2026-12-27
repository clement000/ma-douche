# Protocole BLE des pommeaux Hydrao

L'app lit `2a26`, `ca1d`, `ca21`, `ca23`, `ca24`, `ca28` et `ca33`, et n'écrit que dans `ca22`, `ca1d` et `ca33`.

Tout est dans le service `180f`, sans appairage. Le pommeau n'émet que lorsque l'eau coule. Entiers little-endian.

| Registre | Contenu | Fiabilité |
|---|---|---|
| `ca1c` | u16 cumul (L), u16 douche en cours (L) | sûr |
| `ca1d` | 4 × (litres, R, V, B) : volume où chaque couleur s'arrête ; après la dernière, elle clignote. Modifiable, 16 octets d'un coup | sûr |
| `ca21` | octets 2-3 : nombre de douches en mémoire | captures |
| `ca22` | écriture u16 : numéro de la douche à relire | captures |
| `ca23` | u16 numéro, u16 volume (L), u8 température moyenne /2 (°C), u8 débit moyen = 450 / x (L/min), 2 octets inconnus | v9 : cohérent sur 8 douches réelles ; v8 : température codée autrement |
| `ca24` | version matérielle | sûr |
| `ca26` | u16 durée, en 1/50 s | v9, non vu dans les captures v8 |
| `ca28` | identifiant (12 octets) | sûr |
| `ca31` | débit = 1800 / u16 (L/min) | environ 10 % trop bas sur les captures v8 |
| `ca32` | u16 température, u16 moyenne : /2 (v9), /100 (v8) | échelle v8 à vérifier au thermomètre |
| `ca33` | u16 pause maximale (s) avant une nouvelle douche. Modifiable, de 10 à 600 | d'après ha-hydrao-custom, non vérifié sur un vrai pommeau |
| `2a26` | firmware (texte) | sûr |

Le pommeau ne semble stocker ni date ni durée. Octet 6 de `ca23` : peut-être un temps de pause en secondes (valeurs vues : 0 à 116).

Autre écriture connue, jamais envoyée par l'app : `ca20` (écrire 1 = nouvelle douche, redémarre le pommeau).

Sources : [hydrao-dump](https://github.com/kamaradclimber/hydrao-dump) (captures),
[adizanni/hydrao](https://github.com/adizanni/hydrao), [ha-hydrao-custom](https://github.com/Adrien40/ha-hydrao-custom).
