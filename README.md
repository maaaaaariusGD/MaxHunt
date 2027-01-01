# Manhunt

Cache-cache GPS entre amis (application web mobile + Supabase).

## Installation
1. Créez un projet sur supabase.com.
2. SQL Editor : exécutez `schema.sql`, puis `2-maxhunt.sql`.
3. Authentication > Sign In / Providers : activez Email et Google (Google demande un identifiant OAuth). Dans URL Configuration, mettez l’adresse de votre site.
4. Copiez l'URL du projet et la clé `anon` dans `config.js` (jamais la clé `service_role`).
5. Sur GitHub : New repository > Upload files (tous les fichiers) > Settings > Pages > Deploy from a branch > main / root.
6. Ouvrez l'adresse `https://VOTRE-NOM.github.io/manhunt/` sur les téléphones.

## Architecture
GitHub Pages (interface) -> fonctions SQL Supabase (règles, proximité) -> PostgreSQL. Synchronisation toutes les 3 s.

## Vie privée
Pendant la partie, les joueurs de la partie voient les positions de tous. Personne d'autre n'y a accès. Elles sont supprimées à la fin.

## Limites
L'écran doit rester allumé (pas de GPS en arrière-plan sur le web). Le GPS peut être falsifié.
