# Player ship validation

Across 116 player ships, 110 have a model passing geometry and component checks, 110 have readable texture data, and 110 have both a passing model and a locally linked texture. 0 have every listed renderer material slot resolved in the index.

Each quality lists total triangles across parts. Checks cover vertex buffer presence, triangle index ranges, transform coordinates, mesh filters and renderers. Texture checks read inline and streamed bytes and verify dimensions. Local maps count unique texture references inside the matching texture bundle. Slots count renderer references found in the material index across passing qualities. Direct counts those pointing into the matching texture bundle. A zero denominator means no references were tested.

These structural checks do not verify final prefab overrides, shader appearance, UV alignment or visual fidelity. No meshes or textures were exported.

| Ship | Art | Quality and triangles | Materials | Textures | Local maps | Slots | Direct | Exceptions |
|---|---|---|---|---|---|---|---|---|
| ADMONITION | 154 | - | 0 | 0 | 0/0 | 0/0 | 0 | No indexed model |
| AMALGAM | 112 | qlt0 516, qlt3 12930, qlt4 25842 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| APHELION | 156 | qlt1 1016, qlt2 4066, qlt4 20334 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| AUGUR | 10 | qlt2 2136, qlt4 10679 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| B'CHOR | 64 | qlt2 2959, qlt4 11838 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| B'REL | 13 | qlt2 3917, qlt4 19594 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| BORG CUBE | 139 | qlt0 460, qlt2 4655, qlt4 23921 | 3 | 7 | 7/8 | 0/9 | 0 |  |
| BORG SPHERE | 161 | qlt1 1165, qlt2 4663, qlt4 23323 | 3 | 7 | 7/8 | 0/9 | 0 |  |
| BORTAS | 26 | qlt2 3797, qlt4 18988 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| BOTANY BAY | 15 | qlt1 3085, qlt2 7712, qlt4 15438 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| CENTURION | 90 | qlt2 3101 | 1 | 4 | 4/5 | 0/1 | 0 |  |
| CORVUS | 108 | qlt0 283, qlt1 707, qlt4 14174 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| D'DERIDEX | 110 | qlt0 353, qlt1 882, qlt4 17656 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| D'VOR FEESHA | 113 | qlt0 284, qlt2 2852, qlt4 14396 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| D3 CLASS | 43 | qlt2 1807, qlt4 9038 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| D4 CLASS | 17 | qlt2 3144, qlt4 7863 | 1 | 4 | 4/5 | 0/6 | 0 |  |
| DIVITAE | 136 | qlt1 1085, qlt2 4343, qlt4 21729 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| ECS FORTUNATE | 5 | qlt2 1621 | 1 | 4 | 4/5 | 0/1 | 0 |  |
| ECS HORIZON | 19 | qlt2 3237, qlt4 16197 | 2 | 5 | 5/6 | 0/4 | 0 |  |
| ENTERPRISE NX-01 | 140 | qlt1 1071, qlt2 4246, qlt4 21232 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| ENVOY | 1 | qlt2 1768, qlt4 8845 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| FERENGI D'VOR | 94 | qlt1 1529, qlt2 3059, qlt4 12238 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| GLADIUS | 14 | qlt2 2648, qlt4 6624 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| GORN EVISCERATOR | 141 | qlt1 881, qlt2 3530, qlt4 17650 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| GRISHNAR | 137 | qlt1 1191, qlt2 4767, qlt4 23838 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| GS-31 | 146 | qlt1 1035, qlt2 4142, qlt4 20714 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| HEGH'TA | 82 | - | 0 | 0 | 0/0 | 0/0 | 0 | No indexed model |
| HIJACKED D3 CLASS | 35 | qlt1 1809, qlt2 4526, qlt4 9054 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| HIJACKED LEGIONARY | 36 | qlt1 977, qlt2 2442, qlt4 4886 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| HIJACKED U.S.S. MAYFLOWER | 34 | qlt1 867, qlt2 3469, qlt4 17351 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| I.K.S. AK'VOH | 152 | qlt1 922, qlt2 3690, qlt4 18452 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| I.K.S. BORETH | 149 | qlt1 784, qlt2 3141, qlt4 15714 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| I.K.S. GRE'THOR | 155 | - | 0 | 0 | 0/0 | 0/0 | 0 | No indexed model |
| I.S.S. JELLYFISH | 27 | qlt0 1282, qlt1 5343, qlt4 21376 | 1 | 4 | 4/5 | 0/9 | 0 |  |
| JELLYFISH | 6 | qlt2 3318 | 2 | 4 | 4/6 | 0/4 | 0 |  |
| K'T'INGA | 22 | qlt2 3720, qlt4 18602 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| K'VORT | 31 | qlt1 808, qlt2 3237, qlt4 16197 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| KEHRA | 24 | - | 0 | 0 | 0/0 | 0/0 | 0 | No indexed model |
| KORINAR | 9 | qlt2 4077 | 1 | 4 | 4/5 | 0/1 | 0 |  |
| KOS'KARII | 131 | qlt1 945, qlt2 3783, qlt4 18916 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| KRENCHA | 134 | qlt1 1001, qlt2 4007, qlt4 20039 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| KUMARI | 20 | qlt2 3482, qlt4 17410 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| LEGIONARY | 23 | qlt2 3302 | 1 | 4 | 4/5 | 0/1 | 0 |  |
| MANTIS | 120 | qlt0 347, qlt1 870, qlt4 17423 | 2 | 4 | 4/5 | 0/6 | 0 |  |
| MERIDIAN | 101 | qlt0 345, qlt3 8633, qlt4 17266 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| MINERVA | 127 | qlt0 216, qlt2 2170, qlt4 10856 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| MONAVEEN | 125 | qlt1 1007, qlt2 4028, qlt4 20144 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| MOW'GA | 117 | qlt0 175, qlt1 1004, qlt4 8758 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| NEGH'VAR | 128 | qlt2 3068 | 2 | 5 | 5/6 | 0/2 | 0 |  |
| NORTH STAR | 7 | qlt1 4124, qlt2 4124, qlt4 14599 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| NOVA | 111 | qlt0 391, qlt1 981, qlt4 19643 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| NSEA PROTECTOR | 142 | qlt1 939, qlt2 3278, qlt4 15735 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| ORION CORVETTE | 2 | qlt2 3721, qlt4 18610 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| PHINDRA | 3 | qlt2 3735 | 1 | 4 | 4/5 | 0/1 | 0 |  |
| PILUM | 18 | qlt2 2966 | 1 | 4 | 4/5 | 0/1 | 0 |  |
| PRAEFORTIS | 148 | qlt1 236, qlt2 948, qlt4 4748 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| QUV'SOMPEK | 104 | qlt0 320, qlt1 800, qlt4 16026 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| RA'UL REAVER | 163 | qlt1 652, qlt2 2608, qlt4 13042 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| REALTA | 0 | qlt2 3730, qlt4 9325 | 2 | 5 | 5/6 | 0/4 | 0 |  |
| ROTARRAN | 106 | qlt0 424, qlt1 1060, qlt4 21236 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| SANCTUS | 109 | qlt0 307, qlt1 770, qlt4 15418 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| SARCOPHAGUS | 99 | qlt0 1313, qlt1 2737, qlt4 21906 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| SCIMITAR | 133 | qlt1 684, qlt2 2743, qlt4 13719 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| SELKIE | 138 | qlt1 885, qlt2 3546, qlt4 17738 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| SEPARATIST D3 CLASS | 53 | - | 0 | 0 | 0/0 | 0/0 | 0 | No indexed model |
| SERENE SQUALL | 158 | qlt1 826, qlt2 3317, qlt4 16588 | 3 | 9 | 9/10 | 0/9 | 0 |  |
| SNAKEHEAD | 151 | qlt0 171, qlt2 1721, qlt4 8606 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| SS REVENANT | 144 | qlt1 464, qlt2 1859, qlt4 9298 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| STELLA | 95 | qlt1 2073 | 1 | 4 | 4/5 | 0/1 | 0 |  |
| TALLA | 46 | qlt2 3590, qlt4 17958 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| THE VINDICATOR | 143 | qlt0 1016, qlt2 4070, qlt4 20350 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| TRIBUNE | 81 | qlt1 1022, qlt2 2045, qlt4 8180 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| TURAS | 11 | qlt2 5623 | 2 | 5 | 5/6 | 0/2 | 0 |  |
| U.S.S. AKIRA | 126 | qlt1 738, qlt2 2953, qlt4 14767 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. ANTARES | 33 | qlt2 3237 | 2 | 5 | 5/6 | 0/2 | 0 |  |
| U.S.S. ATHENA | 162 | qlt1 739, qlt2 2957, qlt4 14797 | 3 | 9 | 9/10 | 0/9 | 0 |  |
| U.S.S. BEATTY | 116 | qlt0 420, qlt2 7000, qlt4 20900 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. CERRITOS | 114 | qlt0 267, qlt1 669, qlt4 13374 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. CROZIER | 105 | qlt0 288, qlt1 722, qlt4 14446 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. DAUNTLESS | 159 | qlt0 294, qlt2 2943, qlt4 14726 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. DEFIANT | 121 | qlt0 303, qlt3 7576, qlt4 15154 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. DISCOVERY | 96 | qlt0 1458, qlt1 3040, qlt4 24330 | 2 | 5 | 5/6 | 0/15 | 0 |  |
| U.S.S. ENTERPRISE | 38 | qlt2 9642, qlt4 21082 | 2 | 5 | 5/6 | 0/5 | 0 |  |
| U.S.S. ENTERPRISE M414 | 153 | - | 0 | 0 | 0/0 | 0/0 | 0 | No indexed model |
| U.S.S. ENTERPRISE-A | 80 | qlt1 2789, qlt2 5580, qlt4 22330 | 2 | 5 | 5/6 | 0/15 | 0 |  |
| U.S.S. ENTERPRISE-D | 103 | qlt0 377, qlt1 943, qlt4 18865 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. ENTERPRISE-E | 132 | qlt1 413, qlt2 1654, qlt4 8272 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. EXCELSIOR | 160 | qlt1 985, qlt2 3944, qlt4 19728 | 3 | 9 | 9/10 | 0/9 | 0 |  |
| U.S.S. FRANKLIN | 37 | qlt0 2457, qlt1 4915, qlt4 24584 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| U.S.S. FRANKLIN-A | 100 | qlt0 507, qlt1 1267, qlt4 25368 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| U.S.S. HYDRA | 62 | qlt2 4755, qlt4 19022 | 2 | 4 | 4/5 | 0/4 | 0 |  |
| U.S.S. INTREPID | 8 | qlt2 2935 | 1 | 4 | 4/5 | 0/1 | 0 |  |
| U.S.S. KELCIE MAE | 164 | qlt0 1207, qlt2 1207, qlt4 6039 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. KELVIN | 25 | qlt2 3268, qlt4 16344 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| U.S.S. MAYFLOWER | 12 | qlt2 3469 | 1 | 4 | 4/5 | 0/1 | 0 |  |
| U.S.S. NEWGRANGE | 135 | qlt1 998, qlt2 3992, qlt4 19964 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| U.S.S. NEWTON | 21 | qlt2 3848, qlt4 19245 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| U.S.S. NORTHCUTT | 107 | qlt1 447, qlt2 1790, qlt4 8958 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. RELATIVITY | 145 | qlt0 315, qlt2 3150, qlt4 15757 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. RELIANT | 157 | qlt1 785, qlt2 3146, qlt4 15732 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. SALADIN | 16 | qlt2 2710 | 1 | 4 | 4/5 | 0/1 | 0 |  |
| U.S.S. SOCRATES | 147 | qlt1 1958, qlt2 3918, qlt4 9798 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. STARGAZER | 150 | qlt1 587, qlt2 2349, qlt4 11748 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. TITAN | 129 | qlt1 668, qlt2 2584, qlt4 12922 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. TITAN-A | 123 | qlt1 1020, qlt2 4081, qlt4 20410 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| U.S.S. VENGEANCE | 47 | qlt1 642, qlt2 2573, qlt4 12874 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| U.S.S. VOYAGER | 124 | qlt0 392, qlt1 983, qlt4 19698 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| VAHKLAS | 4 | qlt2 1228, qlt4 6144 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| VALDORE | 91 | qlt2 3190, qlt4 15957 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| VALKIS | 32 | qlt1 808, qlt2 3237, qlt4 16197 | 2 | 5 | 5/6 | 0/6 | 0 |  |
| VELOX | 130 | qlt1 580, qlt2 2323, qlt4 11622 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| VI'DAR | 75 | qlt1 2019, qlt2 4038, qlt4 16152 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| VI'DAR TALIOS | 122 | qlt1 1137, qlt2 4547, qlt4 22736 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| VOR'CHA | 102 | qlt1 627, qlt4 12577 | 1 | 4 | 4/5 | 0/2 | 0 |  |
| VORTA VOR | 63 | qlt0 731, qlt1 1523, qlt4 12188 | 1 | 4 | 4/5 | 0/3 | 0 |  |
| VRAX | 115 | qlt0 210, qlt1 526, qlt4 10552 | 1 | 4 | 4/5 | 0/3 | 0 |  |
