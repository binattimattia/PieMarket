// ============================================================================
// PIEMARKET — Client JavaScript Unificato (Aste in Tempo Reale)
//
// PERCHÉ QUESTO FILE STA NEL BROWSER (FRONTEND)?
// Questo codice viene scaricato ed eseguito dal browser di ciascun utente.
// Qui gestiamo:
//   1. La sessione locale dell'utente tramite localStorage (senza cookie).
//   2. Le chiamate HTTP verso server.js usando fetch() con l'header 'x-user-id'.
//   3. La connessione WebSocket per ricevere in diretta nuove aste, rilanci e scadenze.
//   4. L'aggiornamento dinamico della pagina (DOM), il timer al secondo e i click.
//
// Tutto il file è racchiuso in una IIFE (funzione anonima auto-eseguita):
// (function () { ... })() per isolare le variabili dal resto della pagina.
// ============================================================================

(function () {
    // Chiave sotto la quale salviamo l'oggetto dell'utente loggato nel localStorage del browser
    const CHIAVE_MEMORIA_LOCALE = 'piemarket_user';

    // --- 1. GESTIONE STATO UTENTE E CHIAMATE HTTP ---

    /**
     * Legge i dati dell'utente attualmente loggato dal localStorage.
     * JSON.parse riconverte la stringa salvata in un oggetto JavaScript.
     */
    function ottieniUtenteCorrente() {
        try {
            return JSON.parse(localStorage.getItem(CHIAVE_MEMORIA_LOCALE));
        } catch {
            return null;
        }
    }

    /**
     * Salva l'utente nel localStorage dopo il login o la registrazione.
     * I dati restano memorizzati anche se l'utente aggiorna o chiude la scheda.
     */
    function salvaUtenteCorrente(utente) {
        localStorage.setItem(CHIAVE_MEMORIA_LOCALE, JSON.stringify(utente));
    }

    /**
     * Cancella i dati dell'utente dal localStorage (usato al Logout).
     */
    function rimuoviUtenteCorrente() {
        localStorage.removeItem(CHIAVE_MEMORIA_LOCALE);
    }

    /**
     * Funzione wrapper attorno a fetch() per le chiamate alle API protette.
     * Prende automaticamente l'ID dell'utente loggato e lo inserisce nell'header HTTP 'x-user-id',
     * così il middleware 'richiediAutenticazione' in server.js può riconoscerci.
     */
    function richiestaAutenticata(url, opzioni = {}) {
        const utente = ottieniUtenteCorrente();
        const intestazioni = { ...(opzioni.headers || {}) };
        if (utente && utente.id) {
            intestazioni['x-user-id'] = utente.id;
        }
        return fetch(url, { ...opzioni, headers: intestazioni });
    }

    /**
     * Calcola quanto tempo manca alla scadenza dell'asta confrontando
     * la data di fine (dataScadenzaIso) con l'orologio attuale (Date.now()).
     * Restituisce anche la classe CSS Bootstrap del badge in base all'urgenza.
     */
    function calcolaTempoRimanente(dataScadenzaIso) {
        const differenzaMs = new Date(dataScadenzaIso).getTime() - Date.now();
        if (differenzaMs <= 0) {
            return { terminata: true, testo: 'Asta terminata', classeColore: 'bg-secondary' };
        }

        // Converte i millisecondi in secondi totali, poi in minuti e secondi
        const secondiTotali = Math.floor(differenzaMs / 1000);
        const minuti = Math.floor(secondiTotali / 60);
        const secondi = secondiTotali % 60;

        // Se manca più di 1 ora mostra "Xh Ym", altrimenti mostra "mm:ss" con zero iniziale (padStart)
        let testoFormattato = '';
        if (minuti > 59) {
            const ore = Math.floor(minuti / 60);
            testoFormattato = `${ore}h ${minuti % 60}m`;
        } else {
            testoFormattato = `${String(minuti).padStart(2, '0')}:${String(secondi).padStart(2, '0')}`;
        }

        // Colore dinamico: rosso sotto 1 minuto, giallo sotto 5 minuti, blu oltre 5 minuti
        const classeColore = secondiTotali < 60
            ? 'bg-danger'
            : (secondiTotali < 300 ? 'bg-warning text-dark' : 'bg-primary');

        return {
            terminata: false,
            testo: `⏳ ${testoFormattato}`,
            classeColore: classeColore
        };
    }

    // --- 2. COMUNICAZIONE IN TEMPO REALE TRAMITE WEBSOCKET ---
    // Dizionario che associa ogni nome evento (es. 'BID_PLACED') a una lista di funzioni da eseguire
    const gestoriEventiWebSocket = {};

    /**
     * Apre la connessione WebSocket persistente verso il server (/ws).
     * Se la connessione si chiude (es. riavvio del server), riprova automaticamente dopo 3 secondi.
     */
    function inizializzaWebSocket() {
        const utente = ottieniUtenteCorrente();
        if (!utente) return; // Non apre WebSocket se l'utente è su /login o /register

        // Usa 'wss:' su siti HTTPS, altrimenti 'ws:' su HTTP locale
        const protocollo = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const urlWs = `${protocollo}//${location.host}/ws?userId=${utente.id}`;
        const ws = new WebSocket(urlWs);

        // Quando il server invia un messaggio (broadcast), lo decodifica e avvisa i listener interessati
        ws.onmessage = (evento) => {
            try {
                const { type: tipo, data: dati } = JSON.parse(evento.data);
                const funzioni = gestoriEventiWebSocket[tipo] || [];
                funzioni.forEach(fn => fn(dati));
            } catch (_) {}
        };

        // Riconnessione automatica dopo 3000 ms in caso di disconnessione
        ws.onclose = () => setTimeout(inizializzaWebSocket, 3000);
    }

    /**
     * Registra una funzione (callback) da eseguire quando arriva un determinato evento WebSocket.
     */
    function registraEventoWebSocket(tipo, callback) {
        if (!gestoriEventiWebSocket[tipo]) gestoriEventiWebSocket[tipo] = [];
        gestoriEventiWebSocket[tipo].push(callback);
    }

    // --- 3. CONTROLLO ACCESSO ALLE PAGINE E GESTIONE NAVBAR ---
    function gestisciNavigazione() {
        const utente = ottieniUtenteCorrente();
        const rottaAttuale = location.pathname;
        const ePaginaAutenticazione = ['/login', '/register'].includes(rottaAttuale);

        // Protezione pagine private: se non sei loggato, vai a /login
        if (!utente && !ePaginaAutenticazione) {
            location.href = '/login';
            return;
        }

        // Se sei già loggato e visiti /login o /register, vai direttamente alla Home
        if (utente && ePaginaAutenticazione) {
            location.href = '/';
            return;
        }

        // Mostra lo username dell'utente loggato nella barra in alto
        const spanNomeUtente = document.getElementById('nav-username-display');
        if (utente && spanNomeUtente) {
            spanNomeUtente.textContent = utente.username;
        }

        // Gestisce il click sul bottone "Logout"
        const bottoneLogout = document.getElementById('btn-logout');
        if (bottoneLogout) {
            bottoneLogout.onclick = (e) => {
                e.preventDefault();
                rimuoviUtenteCorrente();
                location.href = '/login';
            };
        }
    }

    // --- 4. LOGICA DELLA PAGINA DI LOGIN (/login) ---
    function inizializzaPaginaLogin() {
        const moduloLogin = document.getElementById('form-login');
        if (!moduloLogin) return; // Esce subito se non siamo sulla pagina di login

        moduloLogin.onsubmit = async (evento) => {
            evento.preventDefault(); // Impedisce il ricaricamento automatico della pagina HTML
            const contenitoreAvvisi = document.getElementById('alert-container');

            try {
                // Invia email e password in formato JSON a POST /api/login
                const risposta = await fetch('/api/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        email: moduloLogin.email.value,
                        password: moduloLogin.password.value
                    })
                });

                const dati = await risposta.json();
                if (risposta.ok) {
                    // Login riuscito: salva utente nel localStorage e entra nella Home
                    salvaUtenteCorrente(dati.user);
                    location.href = '/';
                } else {
                    contenitoreAvvisi.innerHTML = `<div class="alert alert-danger py-2 small">${dati.error}</div>`;
                }
            } catch {
                contenitoreAvvisi.innerHTML = '<div class="alert alert-danger py-2 small">Errore di connessione.</div>';
            }
        };
    }

    // --- 5. LOGICA DELLA PAGINA DI REGISTRAZIONE (/register) ---
    function inizializzaPaginaRegistrazione() {
        const moduloRegistrazione = document.getElementById('form-register');
        if (!moduloRegistrazione) return; // Esce subito se non siamo sulla pagina di registrazione

        moduloRegistrazione.onsubmit = async (evento) => {
            evento.preventDefault();
            const contenitoreAvvisi = document.getElementById('alert-container');

            // Controllo rapido lato browser: le due password devono coincidere
            if (moduloRegistrazione.password.value !== moduloRegistrazione.confirmPassword.value) {
                contenitoreAvvisi.innerHTML = '<div class="alert alert-danger py-2 small">Le password non coincidono.</div>';
                return;
            }

            // Controllo rapido lato browser: blocco immediato se la regione non è Piemonte
            // (Lo stesso controllo viene comunque ripetuto in modo sicuro anche in server.js)
            if (moduloRegistrazione.region.value !== 'Piemonte') {
                contenitoreAvvisi.innerHTML = '<div class="alert alert-warning py-2 small">Piemarket è riservato ai residenti in Piemonte.</div>';
                return;
            }

            try {
                // Invia i 5 campi del form a POST /api/register
                const risposta = await fetch('/api/register', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        username: moduloRegistrazione.username.value,
                        email: moduloRegistrazione.email.value,
                        password: moduloRegistrazione.password.value,
                        confirmPassword: moduloRegistrazione.confirmPassword.value,
                        region: moduloRegistrazione.region.value
                    })
                });

                const dati = await risposta.json();
                if (risposta.ok) {
                    salvaUtenteCorrente(dati.user);
                    location.href = '/';
                } else {
                    contenitoreAvvisi.innerHTML = `<div class="alert alert-danger py-2 small">${dati.error}</div>`;
                }
            } catch {
                contenitoreAvvisi.innerHTML = '<div class="alert alert-danger py-2 small">Errore di connessione.</div>';
            }
        };
    }

    // --- 6. LOGICA DELLA PAGINA HOME: ASTE DAL VIVO (/) ---
    function inizializzaPaginaHome() {
        const grigliaAste = document.getElementById('announcements-grid');
        if (!grigliaAste) return; // Esce subito se non siamo sulla Home

        let elencoAste = [];              // Array in memoria con tutte le aste caricate
        let astaDettaglioCorrente = null; // Memorizza l'asta aperta nel modale "Storico rilanci"

        // Riferimenti agli elementi HTML e ai due modali Bootstrap
        const messaggioVuoto = document.getElementById('empty-state');
        const elementoModaleDettaglio = document.getElementById('modalDetail');
        const modaleDettaglio = elementoModaleDettaglio ? new bootstrap.Modal(elementoModaleDettaglio) : null;
        const elementoModalePubblica = document.getElementById('modalPublish');
        const modalePubblica = elementoModalePubblica ? new bootstrap.Modal(elementoModalePubblica) : null;

        /**
         * Scarica dal server l'elenco di tutte le aste (GET /api/announcements)
         * e aggiorna la griglia HTML.
         */
        async function caricaAste() {
            try {
                const risposta = await richiestaAutenticata('/api/announcements');
                if (risposta.ok) {
                    const dati = await risposta.json();
                    elencoAste = dati.announcements || [];
                    aggiornaGraficaAste();
                }
            } catch (_) {}
        }

        /**
         * Invia una richiesta POST al server per fare un rilancio su un'asta.
         * Usata sia dai bottoni rapidi (+1 €, +5 €) sia dal campo di offerta libera.
         */
        async function inviaOfferta(idAsta, importo) {
            try {
                const risposta = await richiestaAutenticata(`/api/announcements/${idAsta}/bid`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ amount: importo })
                });

                const dati = await risposta.json();
                if (risposta.ok) {
                    // Aggiorna subito la grafica anche prima dell'arrivo del messaggio WebSocket
                    aggiornaAstaInMemoria(dati.announcement);
                } else {
                    alert(dati.error || 'Errore durante l\'offerta.');
                }
            } catch {
                alert('Errore di connessione durante l\'offerta.');
            }
        }

        /**
         * Sostituisce l'asta aggiornata nell'array locale 'elencoAste',
         * ridisegna le card della Home e aggiorna il modale dettaglio se è aperto.
         */
        function aggiornaAstaInMemoria(astaAggiornata) {
            const indice = elencoAste.findIndex(a => a.id === astaAggiornata.id);
            if (indice !== -1) elencoAste[indice] = astaAggiornata;
            aggiornaGraficaAste();

            if (astaDettaglioCorrente && astaDettaglioCorrente.id === astaAggiornata.id) {
                astaDettaglioCorrente = astaAggiornata;
                aggiornaModaleDettaglio();
            }
        }

        /**
         * Costruisce e inserisce nell'HTML le card Bootstrap per ogni asta in 'elencoAste'.
         */
        function aggiornaGraficaAste() {
            grigliaAste.innerHTML = '';
            // Mostra il messaggio "Nessuna asta presente" se l'array è vuoto
            if (messaggioVuoto) {
                messaggioVuoto.classList.toggle('d-none', elencoAste.length > 0);
            }

            const utente = ottieniUtenteCorrente();

            elencoAste.forEach(asta => {
                const infoTempo = calcolaTempoRimanente(asta.expiresAt);
                const eConclusa = asta.status === 'ended' || infoTempo.terminata;
                const eProprietario = utente && utente.id === asta.userId;
                const eMigliorOfferente = utente && utente.id === asta.highestBidderId;

                const colonna = document.createElement('div');
                colonna.className = 'col-md-6 col-lg-4 mb-4';
                colonna.innerHTML = `
                    <div class="card h-100 shadow-sm border-0 ${eConclusa ? 'opacity-75' : ''}">
                        <div class="announcement-img-container position-relative">
                            <img src="${asta.image}" alt="${asta.title}" class="announcement-img" loading="lazy">
                            <!-- Badge timer: l'attributo data-expires permette al setInterval di aggiornarlo ogni secondo -->
                            <span class="badge ${infoTempo.classeColore} position-absolute top-0 start-0 m-2 px-3 py-2 fs-6 shadow-sm auction-timer-badge" data-expires="${asta.expiresAt}">
                                ${infoTempo.testo}
                            </span>
                            <span class="badge bg-dark position-absolute bottom-0 end-0 m-2 px-2 py-1 small">
                                Base: ${asta.startingPrice} €
                            </span>
                        </div>
                        <div class="card-body d-flex flex-column">
                            <h5 class="card-title fw-bold text-truncate mb-1">${asta.title}</h5>
                            <p class="card-text text-muted small text-truncate-2 flex-grow-1">${asta.description}</p>
                            <div class="p-3 my-2 rounded-3 bg-light border">
                                <div class="d-flex justify-content-between align-items-center">
                                    <span class="small text-muted fw-semibold">Offerta Attuale:</span>
                                    <span class="fs-4 fw-bold text-success">${asta.currentBid} €</span>
                                </div>
                                <div class="d-flex justify-content-between align-items-center mt-1 pt-1 border-top small">
                                    <span class="text-muted">Miglior offerente:</span>
                                    <strong class="${eMigliorOfferente ? 'text-primary' : 'text-dark'}">
                                        ${asta.highestBidderUsername ? `${asta.highestBidderUsername} ${eMigliorOfferente ? '(Tu)' : ''}` : 'Nessuna offerta'}
                                    </strong>
                                </div>
                            </div>
                            <div class="mt-2">
                                ${eConclusa ? `
                                    <!-- Caso 1: Asta scaduta/conclusa -->
                                    <div class="alert alert-secondary py-2 mb-0 text-center small fw-semibold">
                                        Asta conclusa! ${asta.highestBidderUsername ? `Vinta da <strong>${asta.highestBidderUsername}</strong> a ${asta.currentBid} €` : 'Nessun acquirente'}
                                    </div>
                                ` : eProprietario ? `
                                    <!-- Caso 2: L'utente loggato è il venditore -->
                                    <div class="alert alert-info py-2 mb-0 text-center small">
                                        Questa è la tua asta. Non puoi rilanciare.
                                    </div>
                                ` : `
                                    <!-- Caso 3: Asta attiva e utente acquirente -> mostra +1 €, +5 € e offerta libera -->
                                    <div class="d-flex gap-2 mb-2">
                                        <button class="btn btn-outline-success btn-sm flex-fill fw-bold" onclick="PiemarketApp.bid('${asta.id}', ${asta.currentBid + 1})">
                                            +1 € (${asta.currentBid + 1} €)
                                        </button>
                                        <button class="btn btn-success btn-sm flex-fill fw-bold" onclick="PiemarketApp.bid('${asta.id}', ${asta.currentBid + 5})">
                                            +5 € (${asta.currentBid + 5} €)
                                        </button>
                                    </div>
                                    <div class="input-group input-group-sm mb-1">
                                        <span class="input-group-text">€</span>
                                        <input type="number" class="form-control" id="custom-bid-${asta.id}" placeholder="Offerta libera" min="${asta.currentBid + 1}">
                                        <button class="btn btn-primary" onclick="PiemarketApp.customBid('${asta.id}', ${asta.currentBid})">Offri</button>
                                    </div>
                                `}
                            </div>
                        </div>
                        <div class="card-footer bg-white border-0 pt-0 pb-3">
                            <button class="btn btn-outline-secondary btn-sm w-100" onclick="PiemarketApp.openDetail('${asta.id}')">
                                Storico rilanci (${asta.bids ? asta.bids.length : 0})
                            </button>
                        </div>
                    </div>
                `;
                grigliaAste.appendChild(colonna);
            });
        }

        /**
         * Riempie il modale di dettaglio (#modalDetail) con i dati dell'asta selezionata
         * e la cronologia di tutti i rilanci in ordine dal più recente al più vecchio.
         */
        function aggiornaModaleDettaglio() {
            const asta = astaDettaglioCorrente;
            if (!asta) return;

            const utente = ottieniUtenteCorrente();
            const infoTempo = calcolaTempoRimanente(asta.expiresAt);
            const eConclusa = asta.status === 'ended' || infoTempo.terminata;
            const eProprietario = utente && utente.id === asta.userId;

            document.getElementById('detail-img').src = asta.image;
            document.getElementById('detail-title').textContent = asta.title;
            document.getElementById('detail-description').textContent = asta.description;
            document.getElementById('detail-starting-price').textContent = `${asta.startingPrice} €`;
            document.getElementById('detail-current-bid').textContent = `${asta.currentBid} €`;
            document.getElementById('detail-highest-bidder').textContent = asta.highestBidderUsername || 'Nessuna offerta ancora';

            const elementoTimer = document.getElementById('detail-timer');
            elementoTimer.textContent = infoTempo.testo;
            elementoTimer.className = `fs-4 fw-bold ${infoTempo.terminata ? 'text-secondary' : 'text-danger'}`;

            // Costruisce la lista dei rilanci invertita ([...asta.bids].reverse() per non modificare l'originale)
            const listaPuntate = document.getElementById('detail-bids-list');
            listaPuntate.innerHTML = (!asta.bids || asta.bids.length === 0)
                ? '<div class="text-muted text-center py-2">Nessun rilancio effettuato. Sii il primo!</div>'
                : [...asta.bids].reverse().map(puntata => `
                    <div class="d-flex justify-content-between align-items-center py-1 border-bottom">
                        <span><strong>${puntata.username}</strong></span>
                        <span class="text-success fw-bold">${puntata.amount} €</span>
                        <span class="text-muted small">${new Date(puntata.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                `).join('');

            // Inserisce i bottoni di rilancio rapido (+1 € / +5 €) anche dentro il modale
            const contenitoreAzioni = document.getElementById('detail-bid-actions');
            if (eConclusa) {
                contenitoreAzioni.innerHTML = `<div class="alert alert-secondary text-center mb-0">Asta conclusa! Vincitore: <strong>${asta.highestBidderUsername || 'Nessuno'}</strong> a <strong>${asta.currentBid} €</strong></div>`;
            } else if (eProprietario) {
                contenitoreAzioni.innerHTML = `<div class="alert alert-info text-center mb-0">Sei il proprietario di questa asta. Non puoi rilanciare.</div>`;
            } else {
                contenitoreAzioni.innerHTML = `
                    <div class="d-flex gap-2">
                        <button class="btn btn-outline-success flex-fill fw-bold" onclick="PiemarketApp.bid('${asta.id}', ${asta.currentBid + 1})">+1 € (${asta.currentBid + 1} €)</button>
                        <button class="btn btn-success flex-fill fw-bold" onclick="PiemarketApp.bid('${asta.id}', ${asta.currentBid + 5})">+5 € (${asta.currentBid + 5} €)</button>
                    </div>
                `;
            }
        }

        // Gestione del form "Crea Nuova Asta" (#form-publish)
        if (elementoModalePubblica) {
            const moduloPubblica = document.getElementById('form-publish');
            moduloPubblica.onsubmit = async (evento) => {
                evento.preventDefault();
                const bottoneInvio = document.getElementById('btn-submit-publish');
                bottoneInvio.disabled = true; // Evita doppi click durante il caricamento dell'immagine

                try {
                    // Usiamo FormData perché il form contiene un file immagine (multipart/form-data)
                    const datiForm = new FormData(moduloPubblica);
                    const risposta = await richiestaAutenticata('/api/announcements', {
                        method: 'POST',
                        body: datiForm
                    });

                    const dati = await risposta.json();
                    bottoneInvio.disabled = false;

                    if (risposta.ok) {
                        moduloPubblica.reset();
                        modalePubblica.hide();
                        // Nota: la card appare automaticamente grazie all'evento WebSocket 'NEW_ANNOUNCEMENT'
                    } else {
                        alert(dati.error || 'Errore creazione asta.');
                    }
                } catch {
                    bottoneInvio.disabled = false;
                    alert('Errore di connessione.');
                }
            };
        }

        // Timer lato browser: ogni 1000 ms (1 secondo) aggiorna il testo e il colore di tutti i countdown
        setInterval(() => {
            document.querySelectorAll('.auction-timer-badge').forEach(badge => {
                const info = calcolaTempoRimanente(badge.getAttribute('data-expires'));
                badge.textContent = info.testo;
                badge.className = `badge ${info.classeColore} position-absolute top-0 start-0 m-2 px-3 py-2 fs-6 shadow-sm auction-timer-badge`;
            });

            // Aggiorna anche il timer nel modale dettaglio se è attualmente aperto
            if (astaDettaglioCorrente) {
                const elementoTimerDettaglio = document.getElementById('detail-timer');
                if (elementoTimerDettaglio) {
                    elementoTimerDettaglio.textContent = calcolaTempoRimanente(astaDettaglioCorrente.expiresAt).testo;
                }
            }
        }, 1000);

        // Espone le funzioni su window.PiemarketApp affinché gli attributi onclick="..." nell'HTML possano chiamarle
        window.PiemarketApp = {
            inviaOfferta,
            bid: inviaOfferta,
            inviaOffertaPersonalizzata: (id, offertaCorrente) => {
                const campoInput = document.getElementById(`custom-bid-${id}`);
                const valoreOfferta = parseFloat(campoInput?.value);
                if (isNaN(valoreOfferta) || valoreOfferta <= offertaCorrente) {
                    alert(`L'offerta deve essere superiore all'offerta attuale (${offertaCorrente} €).`);
                    return;
                }
                inviaOfferta(id, valoreOfferta);
            },
            customBid: (id, offertaCorrente) => window.PiemarketApp.inviaOffertaPersonalizzata(id, offertaCorrente),
            apriDettaglioAsta: (id) => {
                astaDettaglioCorrente = elencoAste.find(a => a.id === id);
                if (astaDettaglioCorrente) {
                    aggiornaModaleDettaglio();
                    modaleDettaglio.show();
                }
            },
            openDetail: (id) => window.PiemarketApp.apriDettaglioAsta(id)
        };

        // Iscrizione ai 4 eventi WebSocket in tempo reale per tenere sincronizzata la Home
        registraEventoWebSocket('NEW_ANNOUNCEMENT', (nuovaAsta) => {
            elencoAste.unshift(nuovaAsta); // Inserisce la nuova asta all'inizio della lista
            aggiornaGraficaAste();
        });

        registraEventoWebSocket('BID_PLACED', aggiornaAstaInMemoria);

        registraEventoWebSocket('AUCTION_ENDED', (astaTerminata) => {
            const asta = elencoAste.find(a => a.id === astaTerminata.id);
            if (asta) asta.status = 'ended';
            aggiornaGraficaAste();
            if (astaDettaglioCorrente && astaDettaglioCorrente.id === astaTerminata.id) {
                astaDettaglioCorrente.status = 'ended';
                aggiornaModaleDettaglio();
            }
        });

        registraEventoWebSocket('ANNOUNCEMENT_REMOVED', ({ id }) => {
            elencoAste = elencoAste.filter(a => a.id !== id); // Rimuove l'asta cancellata
            aggiornaGraficaAste();
        });

        // Primo caricamento delle aste appena si apre la pagina Home
        caricaAste();
    }

    // --- 7. LOGICA DELLA PAGINA "LE MIE ASTE" (/my-announcements) ---
    function inizializzaPaginaMieAste() {
        const contenitoreMieAste = document.getElementById('my-announcements-container');
        if (!contenitoreMieAste) return; // Esce subito se non siamo su /my-announcements

        const messaggioVuoto = document.getElementById('my-empty-state');

        /**
         * Scarica dal server solo le aste create dall'utente loggato (GET /api/announcements/my).
         */
        async function caricaMieAste() {
            try {
                const risposta = await richiestaAutenticata('/api/announcements/my');
                if (risposta.ok) {
                    const dati = await risposta.json();
                    renderizzaMieAste(dati.announcements || []);
                }
            } catch (_) {}
        }

        /**
         * Disegna le card delle proprie aste.
         * Mostra il bottone "Annulla Asta" solo se l'asta è ancora attiva e non ha ricevuto offerte.
         */
        function renderizzaMieAste(lista) {
            contenitoreMieAste.innerHTML = '';
            if (messaggioVuoto) {
                messaggioVuoto.classList.toggle('d-none', lista.length > 0);
            }

            lista.forEach(asta => {
                const infoTempo = calcolaTempoRimanente(asta.expiresAt);
                const eConclusa = asta.status === 'ended' || infoTempo.terminata;

                const colonna = document.createElement('div');
                colonna.className = 'col-md-6 col-lg-4 mb-4';
                colonna.innerHTML = `
                    <div class="card h-100 shadow-sm border-0">
                        <div class="announcement-img-container position-relative">
                            <img src="${asta.image}" alt="${asta.title}" class="announcement-img">
                            <span class="badge ${infoTempo.classeColore} position-absolute top-0 start-0 m-2 px-2 py-1">${infoTempo.testo}</span>
                        </div>
                        <div class="card-body">
                            <h5 class="card-title fw-bold text-truncate">${asta.title}</h5>
                            <p class="card-text text-muted small text-truncate-2">${asta.description}</p>
                            <div class="p-2 bg-light rounded border small mb-2">
                                <div>Base d'asta: <strong>${asta.startingPrice} €</strong></div>
                                <div>Offerta più alta: <strong class="text-success">${asta.currentBid} €</strong></div>
                                <div>Miglior offerente: <strong>${asta.highestBidderUsername || 'Nessuno'}</strong></div>
                                <div>Totale rilanci: <strong>${asta.bids ? asta.bids.length : 0}</strong></div>
                            </div>
                        </div>
                        <div class="card-footer bg-white border-0 pt-0 pb-3">
                            ${(!asta.bids || asta.bids.length === 0) && !eConclusa ? `
                                <button class="btn btn-outline-danger btn-sm w-100" onclick="PiemarketApp.deleteAuction('${asta.id}')">
                                    Annulla Asta
                                </button>
                            ` : `<div class="text-center small text-muted fst-italic">${eConclusa ? 'Asta conclusa' : 'Asta con offerte attive'}</div>`}
                        </div>
                    </div>
                `;
                contenitoreMieAste.appendChild(colonna);
            });
        }

        // Espone la funzione per annullare una propria asta tramite DELETE /api/announcements/:id
        window.PiemarketApp = window.PiemarketApp || {};
        window.PiemarketApp.eliminaAsta = async (id) => {
            if (!confirm('Sei sicuro di voler annullare questa asta?')) return;
            const risposta = await richiestaAutenticata(`/api/announcements/${id}`, { method: 'DELETE' });
            if (risposta.ok) caricaMieAste();
        };
        window.PiemarketApp.deleteAuction = (id) => window.PiemarketApp.eliminaAsta(id);

        // Aggiorna la pagina automaticamente se arriva un'offerta o scade una delle proprie aste
        registraEventoWebSocket('BID_PLACED', caricaMieAste);
        registraEventoWebSocket('AUCTION_ENDED', caricaMieAste);

        caricaMieAste();
    }

    // --- 8. PUNTO DI AVVIO AL CARICAMENTO COMPLETO DELL'HTML ---
    // DOMContentLoaded garantisce che tutti gli elementi HTML esistano prima di cercarli con getElementById.
    // Ogni funzione inizializzaPagina* controlla se la propria pagina è attiva e altrimenti esce subito.
    document.addEventListener('DOMContentLoaded', () => {
        gestisciNavigazione();
        inizializzaWebSocket();
        inizializzaPaginaLogin();
        inizializzaPaginaRegistrazione();
        inizializzaPaginaHome();
        inizializzaPaginaMieAste();
    });
})();
