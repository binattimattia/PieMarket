// ============================================================================
// PIEMARKET — Mercato ad Asta Regionale per il Piemonte (Server Express + WebSocket)
// Progetto didattico TPSIT: compravendita ad asta, rilanci dal vivo e vincolo regionale.
//
// PERCHÉ QUESTO FILE STA SUL SERVER?
// Questo codice viene eseguito da Node.js sul computer server (non nel browser).
// Qui gestiamo:
//   1. Il salvataggio permanente dei dati su file JSON (disco del server).
//   2. Le API HTTP (REST) per registrarsi, autenticarsi, creare aste e fare offerte.
//   3. La sicurezza reale (vincolo Piemonte, divieto di auto-offerta, controllo scadenza).
//   4. Il server WebSocket per inviare gli aggiornamenti in diretta a tutti i browser.
// ============================================================================

// --- 1. IMPORTAZIONE DEI MODULI ---
const http = require('http');           // Modulo nativo Node.js: crea il server HTTP su cui girano sia Express sia WebSocket
const path = require('path');           // Modulo nativo Node.js: costruisce percorsi di file validi su Linux, Windows e macOS
const fs = require('fs');               // Modulo nativo Node.js: permette di leggere, scrivere e creare file/cartelle sul disco
const express = require('express');     // Framework web: semplifica la gestione di rotte (GET, POST, DELETE) e middleware
const multer = require('multer');       // Middleware per Express: serve per ricevere file binari (le immagini caricate dal form)
const { Server: ServerWebSocket } = require('ws'); // Libreria ws: implementa il protocollo WebSocket per la comunicazione bidirezionale

// --- 2. CONFIGURAZIONE E COSTANTI GLOBALI ---
const applicazione = express();                       // Istanza principale dell'applicazione Express
const PORTA = process.env.PORT || 3000;               // Porta su cui ascolta il server (3000 di default, o variabile d'ambiente)
const CARTELLA_DATI = path.join(__dirname, 'data');   // Percorso assoluto della cartella 'data' (__dirname = cartella corrente)
const FILE_UTENTI = 'users.json';                     // Nome del file JSON che memorizza tutti gli utenti registrati
const FILE_ANNUNCI = 'announcements.json';            // Nome del file JSON che memorizza tutte le aste e i relativi rilanci

// --- 3. GESTIONE DELLA PERSISTENZA DEI DATI (FILE JSON) ---

/**
 * Legge in modo asincrono un file JSON contenuto nella cartella 'data/'.
 * Essendo 'async', non blocca il server mentre legge dal disco.
 * Se il file non esiste ancora o contiene JSON non valido, restituisce [] (array vuoto).
 */
async function leggiDati(nomeFile) {
    try {
        const percorsoCompleto = path.join(CARTELLA_DATI, nomeFile);
        const contenuto = await fs.promises.readFile(percorsoCompleto, 'utf-8');
        return JSON.parse(contenuto); // Converte la stringa JSON in un array/oggetto JavaScript
    } catch {
        // In caso di file mancante o vuoto evitiamo il crash restituendo una lista vuota
        return [];
    }
}

/**
 * Salva in modo asincrono un array di dati nel file JSON specificato.
 * JSON.stringify(dati, null, 2) trasforma l'array in testo leggibile indentato di 2 spazi.
 */
async function scriviDati(nomeFile, dati) {
    const percorsoCompleto = path.join(CARTELLA_DATI, nomeFile);
    await fs.promises.writeFile(percorsoCompleto, JSON.stringify(dati, null, 2), 'utf-8');
}

/**
 * Genera un identificatore progressivo semplice e leggibile (es. user1, user2, announcement1).
 * Come funziona:
 *   1. Scorre tutti gli elementi già presenti nella lista.
 *   2. Toglie il prefisso testuale (es. 'user' da 'user3') per ottenere il numero (3).
 *   3. Trova il numero più alto presente e restituisce 'prefisso' + (massimo + 1).
 */
function generaNuovoId(lista, prefisso) {
    let numeroMassimo = 0;
    lista.forEach(elemento => {
        if (elemento && elemento.id) {
            // Sostituisce il prefisso con '' e converte la parte restante in numero intero (base 10)
            const numeroEstratto = parseInt(elemento.id.replace(prefisso, ''), 10);
            if (!isNaN(numeroEstratto) && numeroEstratto > numeroMassimo) {
                numeroMassimo = numeroEstratto;
            }
        }
    });
    return `${prefisso}${numeroMassimo + 1}`;
}

// --- 4. GESTIONE UPLOAD IMMAGINI (MULTER) ---
const cartellaUpload = path.join(__dirname, 'public/uploads');
// Se la cartella public/uploads non esiste ancora, la crea automaticamente
if (!fs.existsSync(cartellaUpload)) {
    fs.mkdirSync(cartellaUpload, { recursive: true });
}

// Configurazione su disco di Multer: decide DOVE salvare il file e CON CHE NOME
const configurazioneArchiviazione = multer.diskStorage({
    destination: (richiesta, file, callback) => callback(null, cartellaUpload),
    filename: (richiesta, file, callback) => {
        // Estrae l'estensione originale (.jpg, .png, ...) e crea un nome univoco col timestamp attuale
        const estensione = path.extname(file.originalname);
        callback(null, `img_${Date.now()}${estensione}`);
    }
});
const gestoreUpload = multer({ storage: configurazioneArchiviazione });

// --- 5. MIDDLEWARE DI BASE E AUTENTICAZIONE ---
// I middleware sono funzioni eseguite in sequenza su ogni richiesta prima di arrivare alla rotta finale.

applicazione.use(express.json());                               // Converte automaticamente il body delle richieste JSON in req.body
applicazione.use(express.urlencoded({ extended: true }));         // Converte i dati inviati da form HTML classici in req.body
applicazione.use(express.static(path.join(__dirname, 'public'))); // Rende accessibili direttamente i file dentro 'public/' (CSS, JS client, foto)

/**
 * Middleware di protezione per le rotte private (es. creare un'asta, fare un'offerta).
 * Per semplicità didattica non usiamo cookie né token JWT:
 *   - Il client invia l'ID utente nell'header HTTP personalizzato 'x-user-id'.
 *   - Questa funzione controlla che l'ID esista davvero dentro users.json.
 *   - Se è valido, salva l'utente in 'richiesta.user' e chiama prossimo() per continuare.
 */
async function richiediAutenticazione(richiesta, risposta, prossimo) {
    // Cerca l'ID utente prima nell'header HTTP, poi eventualmente in query o body
    const idUtente = richiesta.headers['x-user-id'] || richiesta.query.userId || richiesta.body?.userId;
    const utenti = await leggiDati(FILE_UTENTI);
    const utenteTrovato = utenti.find(u => u.id === idUtente);

    if (!utenteTrovato) {
        // 401 = Unauthorized: blocca la richiesta e non esegue la rotta successiva
        return risposta.status(401).json({ error: 'Accesso negato. Utente non autenticato.' });
    }

    richiesta.user = utenteTrovato; // Rende disponibile l'utente autenticato nella rotta successiva
    prossimo();                     // Passa il controllo alla funzione della rotta
}

// --- 6. FUNZIONI DI SUPPORTO PER LE ASTE ---

/**
 * Aggiunge a ciascuna asta il campo 'sellerUsername' (nome utente del venditore).
 * Così il browser può mostrare chi vende l'oggetto senza dover scaricare l'intero file users.json.
 */
function arricchisciAnnuncio(annuncio, utenti) {
    const venditore = utenti.find(u => u.id === annuncio.userId);
    return { ...annuncio, sellerUsername: venditore ? venditore.username : 'Venditore' };
}

/**
 * Controlla tutte le aste salvate e chiude quelle il cui timer è scaduto.
 * Confronta la data di scadenza (expiresAt) con l'orario attuale (Date.now()).
 * Se un'asta attiva è scaduta:
 *   1. Cambia il suo stato da 'active' a 'ended'.
 *   2. Invia un messaggio WebSocket 'AUCTION_ENDED' a tutti i client connessi.
 *   3. Salva la modifica su announcements.json.
 */
async function controllaAsteScadute() {
    const listaAste = await leggiDati(FILE_ANNUNCI);
    let modificato = false;
    const oraAttuale = Date.now();

    listaAste.forEach(asta => {
        if (asta.status === 'active' && new Date(asta.expiresAt).getTime() <= oraAttuale) {
            asta.status = 'ended';
            modificato = true;
            // Notifica in diretta tutti i browser che questa asta è appena terminata
            inviaATutti('AUCTION_ENDED', asta);
        }
    });

    // Scriviamo sul file solo se almeno un'asta ha cambiato stato (risparmio di operazioni su disco)
    if (modificato) {
        await scriviDati(FILE_ANNUNCI, listaAste);
    }
    return listaAste;
}

// --- 7. ROTTE HTML (PAGINE DEL SITO) ---
// Quando il browser visita questi indirizzi, Express invia il corrispondente file HTML dalla cartella 'views/'.
applicazione.get('/', (req, res) => res.sendFile(path.join(__dirname, 'views/home.html')));
applicazione.get('/login', (req, res) => res.sendFile(path.join(__dirname, 'views/login.html')));
applicazione.get('/register', (req, res) => res.sendFile(path.join(__dirname, 'views/register.html')));
applicazione.get('/my-announcements', (req, res) => res.sendFile(path.join(__dirname, 'views/my-announcements.html')));

// --- 8. ROTTE API: AUTENTICAZIONE UTENTI ---

/**
 * POST /api/register
 * Registra un nuovo utente applicando tutte le regole di validazione,
 * inclusa la regola fondamentale del progetto: SOLO residenti in Piemonte.
 */
applicazione.post('/api/register', async (req, res) => {
    try {
        // Estrae i 5 campi inviati dal form di registrazione
        const { username, email, password, confirmPassword, region } = req.body;

        // 1. Controlla che nessun campo sia vuoto
        if (!username || !email || !password || !confirmPassword || !region) {
            return res.status(400).json({ error: 'Tutti i campi sono obbligatori.' });
        }

        // 2. VINCOLO REGIONALE: rifiuta qualsiasi regione diversa da 'Piemonte'
        if (String(region).trim() !== 'Piemonte') {
            return res.status(400).json({
                error: 'Piemarket è riservato ai residenti in Piemonte. Al momento non è possibile registrarsi da un\'altra regione.'
            });
        }

        // 3. Controlla che le due password coincidano e abbiano almeno 6 caratteri
        if (password !== confirmPassword) {
            return res.status(400).json({ error: 'Le password non coincidono.' });
        }
        if (password.length < 6) {
            return res.status(400).json({ error: 'La password deve avere almeno 6 caratteri.' });
        }

        // 4. Controlla che l'email non sia già stata usata da un altro utente
        const utenti = await leggiDati(FILE_UTENTI);
        const emailGiaPresente = utenti.some(u => u.email.toLowerCase() === email.trim().toLowerCase());
        if (emailGiaPresente) {
            return res.status(400).json({ error: 'Indirizzo email già registrato.' });
        }

        // 5. Crea il nuovo oggetto utente con ID progressivo (user1, user2...)
        const nuovoUtente = {
            id: generaNuovoId(utenti, 'user'),
            username: username.trim(),
            email: email.trim().toLowerCase(),
            password: password, // Salvata in chiaro per semplicità didattica (niente hashing)
            region: region.trim(),
            createdAt: new Date().toISOString()
        };

        // Aggiunge l'utente all'array e salva su users.json
        utenti.push(nuovoUtente);
        await scriviDati(FILE_UTENTI, utenti);

        // Rimuove il campo 'password' prima di inviare la risposta al browser (buona pratica di sicurezza)
        const { password: _, ...utenteSicuro } = nuovoUtente;
        res.status(201).json({ success: true, user: utenteSicuro }); // 201 = Created
    } catch (errore) {
        res.status(500).json({ error: errore.message });
    }
});

/**
 * POST /api/login
 * Verifica email e password confrontandole con i dati salvati in users.json.
 */
applicazione.post('/api/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        const utenti = await leggiDati(FILE_UTENTI);
        // Cerca l'utente ignorando maiuscole/minuscole sull'email
        const utente = utenti.find(u => u.email.toLowerCase() === (email || '').trim().toLowerCase());

        if (!utente || utente.password !== password) {
            return res.status(401).json({ error: 'Credenziali non valide. Verifica email e password.' });
        }

        // Restituisce i dati utente senza la password
        const { password: _, ...utenteSicuro } = utente;
        res.json({ success: true, user: utenteSicuro });
    } catch (errore) {
        res.status(500).json({ error: errore.message });
    }
});

/**
 * POST /api/logout
 * Risponde con successo: la rimozione della sessione avviene lato client cancellando il localStorage.
 */
applicazione.post('/api/logout', (req, res) => res.json({ success: true }));

/**
 * GET /api/me
 * Rotta protetta: restituisce i dati dell'utente attualmente autenticato.
 */
applicazione.get('/api/me', richiediAutenticazione, (req, res) => {
    const { password: _, ...utenteSicuro } = req.user;
    res.json({ success: true, user: utenteSicuro });
});

// --- 9. ROTTE API: GESTIONE ASTE E RILANCI ---

/**
 * GET /api/announcements
 * Restituisce tutte le aste (ordinate dalla più recente alla meno recente)
 * dopo aver verificato se qualcuna è scaduta nel frattempo.
 */
applicazione.get('/api/announcements', async (req, res) => {
    try {
        const aste = await controllaAsteScadute();
        const utenti = await leggiDati(FILE_UTENTI);
        // Ordina dalla data di creazione più recente alla più vecchia
        aste.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        res.json({ success: true, announcements: aste.map(a => arricchisciAnnuncio(a, utenti)) });
    } catch (errore) {
        res.status(500).json({ error: errore.message });
    }
});

/**
 * GET /api/announcements/my
 * Rotta protetta: restituisce solo le aste create dall'utente loggato (escluse quelle eliminate).
 */
applicazione.get('/api/announcements/my', richiediAutenticazione, async (req, res) => {
    try {
        const aste = await controllaAsteScadute();
        const utenti = await leggiDati(FILE_UTENTI);
        const mieAste = aste.filter(a => a.userId === req.user.id && a.status !== 'deleted');
        mieAste.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        res.json({ success: true, announcements: mieAste.map(a => arricchisciAnnuncio(a, utenti)) });
    } catch (errore) {
        res.status(500).json({ error: errore.message });
    }
});

/**
 * GET /api/announcements/:id
 * Restituisce i dettagli di una singola asta identificata dal parametro ':id' nell'URL.
 */
applicazione.get('/api/announcements/:id', async (req, res) => {
    try {
        const aste = await controllaAsteScadute();
        const asta = aste.find(a => a.id === req.params.id && a.status !== 'deleted');
        if (!asta) return res.status(404).json({ error: 'Asta non trovata.' });

        const utenti = await leggiDati(FILE_UTENTI);
        res.json({ success: true, announcement: arricchisciAnnuncio(asta, utenti) });
    } catch (errore) {
        res.status(500).json({ error: errore.message });
    }
});

/**
 * POST /api/announcements
 * Rotta protetta: pubblica una nuova asta con immagine e timer di scadenza.
 * Usa 'gestoreUpload.single('image')' per salvare il file immagine prima di eseguire il codice della rotta.
 */
applicazione.post('/api/announcements', richiediAutenticazione, gestoreUpload.single('image'), async (req, res) => {
    try {
        // Verifica che Multer abbia ricevuto e salvato un'immagine
        if (!req.file) {
            return res.status(400).json({ error: 'L\'immagine dell\'asta è obbligatoria.' });
        }

        const { title, description, price, durationMinutes } = req.body;
        const prezzoIniziale = Number(price);
        // La durata minima è 1 minuto; se non specificata usa 5 minuti
        const minutiDurata = Math.max(1, parseInt(durationMinutes, 10) || 5);

        if (!title || !description || isNaN(prezzoIniziale) || prezzoIniziale < 0) {
            return res.status(400).json({ error: 'Dati asta non validi.' });
        }

        const aste = await leggiDati(FILE_ANNUNCI);
        const adesso = new Date();
        // Calcola la data di scadenza esatta sommando i minuti (convertiti in millisecondi) all'ora attuale
        const dataScadenza = new Date(adesso.getTime() + minutiDurata * 60 * 1000).toISOString();

        const nuovaAsta = {
            id: generaNuovoId(aste, 'announcement'), // es. announcement1
            userId: req.user.id,                      // ID del venditore autenticato
            title: title.trim(),
            description: description.trim(),
            startingPrice: prezzoIniziale,            // Base d'asta originale
            currentBid: prezzoIniziale,               // Offerta corrente (all'inizio coincide col prezzo base)
            highestBidderId: null,                    // Nessun offerente iniziale
            highestBidderUsername: null,
            image: `/uploads/${req.file.filename}`,   // Percorso pubblico per mostrare l'immagine nel browser
            durationMinutes: minutiDurata,
            expiresAt: dataScadenza,                  // Timestamp ISO di fine asta
            status: 'active',                         // Stati possibili: 'active', 'ended', 'deleted'
            bids: [],                                 // Array che conterrà tutta la cronologia dei rilanci
            createdAt: adesso.toISOString(),
            updatedAt: adesso.toISOString()
        };

        aste.push(nuovaAsta);
        await scriviDati(FILE_ANNUNCI, aste);

        const utenti = await leggiDati(FILE_UTENTI);
        const astaArricchita = arricchisciAnnuncio(nuovaAsta, utenti);

        // Broadcast WebSocket: tutti gli utenti connessi vedono comparire subito la nuova asta senza ricaricare
        inviaATutti('NEW_ANNOUNCEMENT', astaArricchita);
        res.status(201).json({ success: true, announcement: astaArricchita });
    } catch (errore) {
        res.status(500).json({ error: errore.message });
    }
});

/**
 * POST /api/announcements/:id/bid
 * Rotta protetta: registra un nuovo rilancio sull'asta (sia +1€/+5€ sia offerta libera).
 * Applica tutte le regole di correttezza lato server affinché non siano aggirabili dal browser.
 */
applicazione.post('/api/announcements/:id/bid', richiediAutenticazione, async (req, res) => {
    try {
        const importoOfferta = Number(req.body.amount);
        if (isNaN(importoOfferta) || importoOfferta <= 0) {
            return res.status(400).json({ error: 'Importo offerta non valido.' });
        }

        const aste = await leggiDati(FILE_ANNUNCI);
        const asta = aste.find(a => a.id === req.params.id && a.status !== 'deleted');
        if (!asta) return res.status(404).json({ error: 'Asta non trovata.' });

        // REGOLA 1: Chi ha creato l'asta NON può rilanciare sul proprio oggetto
        if (asta.userId === req.user.id) {
            return res.status(400).json({ error: 'Non puoi fare offerte sulla tua stessa asta.' });
        }

        // REGOLA 2: Controlla che l'asta sia ancora attiva e il timer non sia scaduto
        if (asta.status !== 'active' || new Date(asta.expiresAt).getTime() <= Date.now()) {
            asta.status = 'ended';
            await scriviDati(FILE_ANNUNCI, aste);
            inviaATutti('AUCTION_ENDED', asta);
            return res.status(400).json({ error: 'L\'asta è terminata.' });
        }

        // REGOLA 3: La nuova offerta deve superare l'offerta attuale
        if (importoOfferta <= asta.currentBid) {
            return res.status(400).json({
                error: `L'offerta deve essere superiore all'offerta attuale (${asta.currentBid} €).`
            });
        }

        // Tutto valido: aggiorna l'offerta corrente e il miglior offerente
        const dataRilancio = new Date().toISOString();
        asta.currentBid = importoOfferta;
        asta.highestBidderId = req.user.id;
        asta.highestBidderUsername = req.user.username;
        asta.updatedAt = dataRilancio;

        // Salva il rilancio nello storico dell'asta con ID progressivo (bid1, bid2...)
        asta.bids.push({
            id: `bid${asta.bids.length + 1}`,
            userId: req.user.id,
            username: req.user.username,
            amount: importoOfferta,
            createdAt: dataRilancio
        });

        await scriviDati(FILE_ANNUNCI, aste);

        const utenti = await leggiDati(FILE_UTENTI);
        const astaArricchita = arricchisciAnnuncio(asta, utenti);

        // Broadcast WebSocket: aggiorna prezzo e miglior offerente in tempo reale su tutti i browser
        inviaATutti('BID_PLACED', astaArricchita);
        res.json({ success: true, announcement: astaArricchita });
    } catch (errore) {
        res.status(500).json({ error: errore.message });
    }
});

/**
 * DELETE /api/announcements/:id
 * Rotta protetta: permette al proprietario di annullare/rimuovere una propria asta.
 */
applicazione.delete('/api/announcements/:id', richiediAutenticazione, async (req, res) => {
    try {
        const aste = await leggiDati(FILE_ANNUNCI);
        const asta = aste.find(a => a.id === req.params.id);
        if (!asta) return res.status(404).json({ error: 'Asta non trovata.' });

        // Solo il creatore dell'asta può eliminarla (403 = Forbidden)
        if (asta.userId !== req.user.id) return res.status(403).json({ error: 'Non autorizzato.' });

        // Soft-delete: cambia lo stato a 'deleted' invece di rimuovere fisicamente la voce
        asta.status = 'deleted';
        await scriviDati(FILE_ANNUNCI, aste);

        // Avvisa tutti i browser di togliere la card dalla Home
        inviaATutti('ANNOUNCEMENT_REMOVED', { id: asta.id });
        res.json({ success: true, message: 'Asta rimossa.' });
    } catch (errore) {
        res.status(500).json({ error: errore.message });
    }
});

// --- 10. SERVER HTTP, WEBSOCKET NATIVO E TIMER DI BACKGROUND ---
// Creiamo un server HTTP unico che ospita sia Express (richieste REST) sia WebSocket (su /ws)
const serverHttp = http.createServer(applicazione);
const serverWs = new ServerWebSocket({ server: serverHttp, path: '/ws' });

// Evento scatenato ogni volta che un browser apre una connessione WebSocket verso /ws
serverWs.on('connection', (clientWs, richiestaHttp) => {
    // Legge l'ID utente passato come parametro nell'URL (es. ws://localhost:3000/ws?userId=user1)
    const urlRichiesta = new URL(richiestaHttp.url, `http://${richiestaHttp.headers.host || 'localhost'}`);
    clientWs.userId = urlRichiesta.searchParams.get('userId') || 'anon';
    console.log(`[WebSocket] Connesso: ${clientWs.userId}`);

    clientWs.on('close', () => {
        console.log(`[WebSocket] Chiuso: ${clientWs.userId}`);
    });
});

/**
 * Funzione di Broadcast: invia un messaggio JSON a TUTTI i browser attualmente connessi.
 * Viene chiamata quando nasce un'asta, arriva un rilancio, scade un'asta o ne viene rimossa una.
 */
function inviaATutti(tipo, dati = {}) {
    const messaggioSerializzato = JSON.stringify({ type: tipo, data: dati });
    serverWs.clients.forEach(client => {
        // readyState === 1 corrisponde a WebSocket.OPEN (connessione attiva e pronta a ricevere)
        if (client.readyState === 1) {
            client.send(messaggioSerializzato);
        }
    });
}

// Controllo periodico automatico: ogni 3 secondi (3000 ms) verifica se qualche asta è scaduta
const intervalloControlloScadenze = setInterval(controllaAsteScadute, 3000);

// Avvia l'ascolto sulla porta SOLO se server.js è eseguito direttamente (es. 'node server.js')
// Se invece viene importato da test.js con require('./server'), i test avviano il server su una porta dedicata
if (require.main === module) {
    serverHttp.listen(PORTA, () => {
        console.log(`Piemarket (Aste) avviato su http://localhost:${PORTA}`);
    });
}

// Esporta gli oggetti principali per permettere ai test automatizzati di controllare server e timer
module.exports = {
    app: applicazione,
    server: serverHttp,
    expiryInterval: intervalloControlloScadenze,
    applicazione,
    serverHttp,
    intervalloControlloScadenze
};
