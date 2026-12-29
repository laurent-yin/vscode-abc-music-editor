# Accompagnement avec `chord` et `chordkit`

[Guide de la prévisualisation](preview-guide.md) |
[Documentation officielle](https://moinejf.pages-perso.free.fr/abcm2ps-doc/chord.html)

Cette explication française est une rédaction originale fondée sur la
documentation officielle et sur l'implémentation embarquée dans cette extension.
Elle distingue le fonctionnement prévu des limites effectivement constatées.
Elle ne modifie ni la documentation du site ni le code abc2svg.

Vérification effectuée le 27 novembre 2026 avec la révision abc2svg
`2ef8159a5e80c3be65ca8d0388f9494f488cf8c7`, indiquée dans le
[manifeste des fichiers vendorisés](../vendor/abc2svg-manifest.json).
Les exemples recommandés et les principaux écarts ont été vérifiés sur les
événements de playback produits par `out/lib/`. Ces limites devront être
réévaluées après une mise à jour.

## 1. Deux fonctions différentes

- `%%chordkit` définit les notes associées aux lettres d'un pattern et les
  réglages de l'accompagnement.
- `%%chord` définit le rythme : quelles attaques jouer et pendant combien de
  mesures répéter ce pattern.

L'harmonie vient des symboles d'accord écrits dans la musique, par exemple
`"C"`, `"Dm"` ou `"G7"`. Un pattern ne fixe donc pas une suite de hauteurs
absolues : il est interprété avec l'accord actif à chaque attaque.

Ces commandes concernent le playback, pas le placement des accords imprimés.
Elles sont spécifiques à abc2svg et ne font pas partie de la notation ABC
standard.

## 2. Définir les attaques avec `chordkit`

```abc
%%chordkit f=1, c=135 z=0 G=5,
```

Chaque lettre devient un raccourci pour une attaque :

| Lettre | Définition | Signification |
|---|---|---|
| `f` | `1,` | première note de l'accord, une octave plus bas |
| `c` | `135` | trois notes jouées simultanément |
| `z` | `0` | silence |
| `G` | `5,` | troisième note de l'accord, une octave plus bas |

Ces lettres sont personnalisables et sensibles à la casse. Ici, `G` est un
nom de raccourci : il ne désigne pas nécessairement la note sol.

### Les chiffres : choisir des notes, pas des durées

Pour un accord simple sans basse imposée :

| Symbole écrit | `1` | `3` | `5` |
|---|---|---|---|
| C | do | mi | sol |
| Cm | do | mi bémol | sol |
| Csus4 | do | fa | sol |

Les noms `1`, `3`, `5` rappellent fondamentale, tierce et quinte, mais
l'implémentation sélectionne les trois premières notes de la liste constituant
l'accord. La qualité de l'accord change donc les notes obtenues.
Une basse indiquée après `/` peut aussi réordonner cette liste : il ne faut
pas considérer `1` comme une garantie de fondamentale dans tous les renversements.

`135` est **une seule attaque de trois notes**, pas trois attaques successives.
`0`, employé seul comme élément du pattern, produit un silence ; ne pas
l'insérer dans un voicing pour exprimer un silence entre ses notes.

### Virgules et apostrophes : changer l'octave

Chaque signe concerne uniquement le chiffre qui le précède :

- `1,` : abaisser cette note d'une octave ;
- `1,,` : l'abaisser de deux octaves ;
- `1'` : la monter d'une octave ;
- `1,35` : abaisser la première note, sans déplacer les deux suivantes.

Ce sont des décalages relatifs au registre de l'accompagnement, pas à celui
de la mélodie.

### Limite actuelle des sélecteurs `7`, `8`, `9`

La documentation les présente comme septième, neuvième et onzième, avec
des notes de remplacement si l'enrichissement manque.
**Ce n'est pas le comportement de cette révision.**

Utilisés individuellement, ces trois sélecteurs choisissent tous la dernière
note de la liste constituant les accords testés :

| Symbole | `7`, `8` ou `9` joué seul |
|---|---|
| C | sol |
| C7 | si bémol |
| C9 | ré |
| C11 | fa |

Dans un voicing, certaines répétitions sont supprimées. Ainsi, `135789`
sur C9 produit do-mi-sol-ré : **la septième est omise**.
Il ne faut donc pas utiliser ces sélecteurs pour garantir un voicing enrichi.

### L'astérisque `*`

L'intention documentée est de réserver une note à un instrument de basse
distinct. Cette fonctionnalité n'est pas implémentée.

En tête d'un voicing, `*` est ignoré : `*1,` et `1,` produisent les mêmes
notes et utilisent le même instrument. Ne pas utiliser plusieurs `*`
dans un voicing ; leur prise en charge n'est pas fiable.

## 3. Définir le rythme avec `chord`

### Pattern de lettres

```abc
%%chord 2 fczcGczc
```

Avec les raccourcis définis plus haut, les huit éléments sont joués dans
l'ordre pendant deux mesures. Le pattern recommence ensuite.

En 2/4, deux mesures représentent une ronde : avec huit éléments de même
durée, chaque élément occupe une croche. Avec seize éléments, chaque élément
occuperait une double croche.

La durée des pas vient donc du nombre de mesures et de la longueur du
pattern, **pas de `L:` ni des durées des notes de la mélodie**.

Dans la syntaxe symbolique, omettre le nombre de mesures donne une mesure :

```abc
%%chord fczc
```

Utiliser explicitement de petits nombres de mesures, comme `1` ou `2` :
le parseur de cette révision ne lit qu'un caractère pour ce nombre.

### Pattern de voicings explicites

Le même pattern peut être écrit sans raccourcis :

```abc
%%chord 2 1, 135 0 135 5, 135 0 135
```

Les espaces séparent les attaques ; les chiffres contigus appartiennent
à la même attaque. Dans cette syntaxe, **toujours préciser le nombre de
mesures**, sinon le premier chiffre risque d'être interprété comme ce nombre.

### Prolonger une attaque

Dans un pattern de lettres, `c2` occupe deux pas : une attaque puis une
prolongation. `c+` a le même effet.

```abc
%%chord 1 c2zc
```

Ce pattern comporte quatre pas temporels : `c`, prolongation, `z`, `c`.
En 2/4, le premier accord dure une noire, puis viennent un silence d'une
croche et une nouvelle attaque d'une croche.

Dans la syntaxe explicite, la prolongation s'écrit avec un élément `+` :

```abc
%%chord 1 135 + 0 135
```

Les multiplicateurs symboliques `2` à `8` fonctionnent dans cette révision ;
`9` est rejeté, contrairement à ce que pourrait laisser penser une règle
générale de multiplicateur à un chiffre.

### Accords tenus sans pattern rythmique

Si `+` est le premier élément, chaque accord est tenu jusqu'au changement
de symbole suivant :

```abc
%%chord +135
```

Cela tient le voicing `135`. Avec `%%chord +` seul, cette révision joue
l'accord complet avec une note grave supplémentaire. Le voicing par défaut
n'est donc pas exactement le texte `*1,139` annoncé par la page officielle.

## 4. Instrument, volume et registre

Placer ces réglages dans l'en-tête du morceau, avant `K:` :

```abc
%%chordkit instr="guit nyl" vol=40 oct=-
```

| Paramètre | Fonction |
|---|---|
| `instr` | choisir un instrument par son nom anglais, éventuellement abrégé |
| `prog` | choisir un numéro de programme General MIDI, de `0` à `127` |
| `vol` | régler le volume MIDI |
| `oct` | `+` monte l'accompagnement d'une octave ; `-` le descend d'une octave |

`instr="guit nyl"` sélectionne la guitare acoustique nylon, programme `24`
en numérotation à partir de zéro. `prog=24` évite l'ambiguïté des noms abrégés.
`oct` définit un décalage ; ce n'est pas une transposition cumulative.

Limites constatées :

- `vol=0` est accepté mais remplacé par le volume par défaut, **75** ;
  ne pas l'utiliser pour couper l'accompagnement ;
- les changements de programme, volume et octave via `chordkit` en cours
  de morceau sont enregistrés mais ignorés par le générateur ;
- l'instrument et le volume d'une basse séparée ne sont pas disponibles.

## 5. Ajouter des qualités d'accord

La syntaxe prévue est une définition `type=qualité:notesABC` :

```text
%%chordkit type=m9:C_EG_Bd
```

Les notes décrivent l'accord avec do comme fondamentale de référence ;
le générateur doit ensuite le transposer selon le symbole écrit.
Chaque définition exige son propre `type=`. La liste
`type=m:C_EG dim:C_E^F` de la page officielle n'est pas conforme à la
syntaxe du parseur.

**Cette fonction n'est pas utilisable dans la révision vérifiée :**

1. l'affectation utilise une variable `chnm` non définie dans cette fonction,
   ce qui déclenche `ReferenceError: chnm is not defined` ;
2. le convertisseur de notes lit `^` et `_`, mais n'applique pas leur
   altération au résultat ;
3. ce convertisseur n'est pas un parseur ABC complet : ne pas supposer qu'il
   accepte les durées, les octaves avec virgules ou toutes les altérations ABC.

Le deuxième défaut est visible dans le code mais reste masqué au playback
par le premier. Ces défauts doivent être signalés upstream, pas corrigés
dans les fichiers vendorisés de l'extension.

### Alternative fonctionnelle : `MIDI chordname`

```abc
%%MIDI chordname m9 0 3 7 10 14
%%MIDI chordname maj9 0 4 7 11 14
```

Les nombres sont des intervalles en **demi-tons depuis la fondamentale** :
`3` est une tierce mineure, `10` une septième mineure et `14` une neuvième.
Ils n'ont pas le même sens que les sélecteurs numériques de voicing.
Le nom est le suffixe de l'accord : `m9` sert notamment à Cm9, Dm9, etc.

Pour jouer toutes les notes de ces accords, préférer `%%MIDI gchord` avec
l'événement `c`. Son `c` sélectionne directement la liste complète,
contrairement au raccourci symbolique par défaut de `%%chord`, qui passe
par `135789` et peut omettre des enrichissements.

La table interne reconnaît plusieurs qualités courantes, mais pas tous les
enrichissements. Sans définition supplémentaire, Cm9 est simplifié en
mineur, C13 et C7b9 en majeur ; Cmaj9 est même interprété comme un mineur
simple par le fallback. Ces substitutions ne déclenchent pas d'avertissement.

## 6. Arrêter et reprendre : limites actuelles

La page officielle annonce `%%chord 0` pour arrêter et un nombre non nul
pour reprendre sans redéfinir le pattern. Cette révision ne permet pas de
recommander ce comportement :

- après un pattern actif, `%%chord 0` sans liste provoque une erreur ;
- `%%chord 1` sans liste provoque également une erreur ;
- dans l'en-tête, `%%chord 0 135` ne désactive pas un pattern déjà défini ;
- en cours de morceau, `[I:chord 0 135]` arrête effectivement la génération,
  mais une reprise ultérieure avec `[I:chord 1 135]` peut réintroduire des
  attaques dans la période qui devait rester silencieuse.

Le dernier comportement a été reproduit avec trois mesures : accord actif,
mesure coupée, puis reprise. Une attaque parasite apparaît dans la mesure
coupée. Ne pas présenter l'arrêt/reprise comme fiable sans nouvelle validation.

## 7. Exemples complets vérifiés

### Rythme et voicing personnalisés

```abc
X:1
T:Accompagnement personnalise sur deux mesures
M:2/4
L:1/4
Q:1/4=90
%%chordkit f=1, c=135 z=0 G=5,
%%chordkit prog=24 vol=40
%%chord 2 fczcGczc
K:C
"C"C2 | "C"E2 | "F"F2 | "G"G2 |]
```

### Accords enrichis joués intégralement

```abc
X:1
T:Neuviemes avec chordname et gchord
M:2/4
L:1/4
Q:1/4=90
%%MIDI chordname m9 0 3 7 10 14
%%MIDI chordname maj9 0 4 7 11 14
%%MIDI chordprog 24
%%MIDI chordvol 40
%%MIDI gchord fc
K:C
"Cm9"C2 | "Cmaj9"C2 | "Dm9"D2 | "G7"G2 |]
```

## 8. Anticipation harmonique

Ni `chord`, ni `chordkit`, ni `gchord` ne choisissent automatiquement
l'accord suivant avant son symbole écrit. Les attaques utilisent l'accord
actif à leur position temporelle. Régler un pattern sur deux mesures ne
change pas cette règle.

L'anticipation propre à une levada de samba ou de choro demanderait donc
une fonctionnalité supplémentaire de sélection de l'harmonie au playback.

## Références d'implémentation

- [Table des qualités d'accord](../lib/snd-1.js#L3268)
- [Traitement de `chordkit`](../lib/snd-1.js#L3453)
- [Traitement de `chord`](../lib/snd-1.js#L3610)
- [Sélecteurs numériques de voicing](../lib/snd-1.js#L3870)
- [Événements `c`, `f` et `b` de `gchord`](../lib/snd-1.js#L3950)
- [Génération et changements en cours de morceau](../lib/snd-1.js#L4025)
- [Traitement de `MIDI chordname`](../lib/MIDI-1.js#L103)
