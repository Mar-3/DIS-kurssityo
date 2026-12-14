# DIS-kurssiotyon monoliittirepo
käyttäkää omia branchei tjsp 


# Postgresql
Docker-compose setuppi joka avaa kolme tyhjää postgresql database docker-composella 
Käytetyt portit: 5432(master), 5433, 5434
username: un1
password: pw1
(nää vaihdetaan tai laitetaan .enviin : )) 

vaatii docker-composen

kansiossa /postgres :
`docker-compose up -d`

alasajo 
`docker compose down`

Jos muutoksia skeemassa ja tarvitaan uusi alustus, voidaan poistaa volumet
`docker compose down -v`

