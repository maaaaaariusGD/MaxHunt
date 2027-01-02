# MaxHunt
Chasse GPS entre amis : GitHub Pages + Supabase, cartes OpenFreeMap (MapLibre).

1. Supabase > SQL Editor : `schema.sql` puis `2-maxhunt.sql` (une seule fois).
2. Authentication : Email (et Google en option), adresse du site dans URL Configuration.
3. `config.js` : URL et clé publishable (jamais la clé secrète).
4. Envoyer tous les fichiers sur GitHub, puis Settings > Pages > main / root.

Limites : écran allumé nécessaire pour le GPS, 20 joueurs maximum, actualisation toutes les 3 s.
