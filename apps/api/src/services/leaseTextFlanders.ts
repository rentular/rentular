/**
 * The wording of a Flemish residential lease, in four languages.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock.
 * It holds Flemish wording only, drafted against the Vlaams Woninghuurdecreet
 * of 9 November 2018 (arts. 8, 9, 11, 16 to 23 and 37), and nothing in it is
 * written to be reused for another region. Wallonia and Brussels are two other
 * statutes with their own modules.
 *
 * The wording is a draft. The owner approves it per language before any
 * generated lease reaches a real tenant.
 *
 * The explanatory note of art. 10 is referred to and not attached: art. 8, 7
 * requires the reference, and Rentular does not hold the government document,
 * so the text says it is not part of this file and that the landlord hands it
 * over separately. It never says the note forms part of the lease.
 */

import {
  formatEur,
  formatLongDate,
  type LetterLanguage,
} from "../lib/belgianFormat";
import type {
  LeaseDocumentParams,
  LeaseParty,
} from "./leaseDocumentTypes";
import { depositCapMonths } from "./leaseParticulars";
import type {
  LeaseArticle,
  RegionLeaseContent,
  RegionLeaseText,
} from "./leaseText";

/** The three types this module writes. */
type ResidentialType =
  | "residential_short"
  | "residential_long"
  | "residential_lifetime";

interface FlandersCopy {
  title: string;
  optionalClausesHeading: string;
  signatureIntro: string;
  roleLabels: { landlord: string; tenant: string };
  titles: {
    parties: string;
    premises: string;
    duration: string;
    rent: string;
    charges: string;
    deposit: string;
    inventory: string;
    termination: string;
    registration: string;
    annex: string;
  };
  landlordHeading: string;
  tenantHeading: string;
  domicile(value: string): string;
  registeredOffice(value: string): string;
  enterprise(value: string): string;
  register(value: string): string;
  birth(date: string, place: string): string;
  partiesClosing: string;
  premisesLines(address: string, description: string): string[];
  natureLine: Record<ResidentialType, string>;
  startLine(date: string): string;
  endLine(date: string): string;
  rentLines(rent: string, day: string): string[];
  chargesNone: string;
  chargesFixed(amount: string): string;
  chargesProvision(amount: string): string;
  depositLines(amount: string, cap: string, account: string | null): string[];
  inventoryLines: string[];
  terminationLines: Record<ResidentialType, string[]>;
  registrationLines: string[];
  annexLines: string[];
}

const FLANDERS_COPY: Record<LetterLanguage, FlandersCopy> = {
  nl: {
    title: "Woninghuurovereenkomst naar Vlaams recht",
    optionalClausesHeading: "Bijkomende bedingen",
    signatureIntro:
      "De partijen hebben deze overeenkomst gelezen en ondertekenen haar elektronisch.",
    roleLabels: { landlord: "De verhuurder", tenant: "De huurder" },
    titles: {
      parties: "Partijen",
      premises: "Het gehuurde goed",
      duration: "Aard en duur van de overeenkomst",
      rent: "Huurprijs",
      charges: "Kosten en lasten",
      deposit: "Huurwaarborg",
      inventory: "Plaatsbeschrijving",
      termination: "Beëindiging van de overeenkomst",
      registration: "Registratie",
      annex: "Toelichting bij de huurovereenkomst",
    },
    landlordHeading: "De verhuurder:",
    tenantHeading: "De huurder:",
    domicile: (value) => `met woonplaats te ${value}`,
    registeredOffice: (value) => `met maatschappelijke zetel te ${value}`,
    enterprise: (value) => `ondernemingsnummer ${value}`,
    register: (value) => `rijksregisternummer ${value}`,
    birth: (date, place) => `geboren op ${date} te ${place}`,
    partiesClosing:
      "De partijen sluiten deze overeenkomst onder het Vlaams Woninghuurdecreet van 9 november 2018. Het goed dient tot hoofdverblijfplaats van de huurder.",
    premisesLines: (address, description) => [
      `De verhuurder verhuurt aan de huurder het goed gelegen te ${address}.`,
      `Het gehuurde omvat ${description}.`,
      "De huurder gebruikt het goed uitsluitend als woning.",
    ],
    natureLine: {
      residential_long:
        "Deze overeenkomst is een huurovereenkomst voor negen jaar, zoals artikel 16 van het Vlaams Woninghuurdecreet die regelt.",
      residential_short:
        "Deze overeenkomst is een huurovereenkomst van korte duur in de zin van artikel 21 van het Vlaams Woninghuurdecreet. Zij duurt ten hoogste drie jaar en is binnen diezelfde drie jaar eenmaal schriftelijk verlengbaar.",
      residential_lifetime:
        "Deze overeenkomst is een levenslange huurovereenkomst in de zin van artikel 23 van het Vlaams Woninghuurdecreet. Zij eindigt van rechtswege bij het overlijden van de huurder.",
    },
    startLine: (date) => `De huur gaat in op ${date}.`,
    endLine: (date) => `De huur eindigt op ${date}.`,
    rentLines: (rent, day) => [
      `De huurprijs bedraagt ${rent} per maand.`,
      `De huurprijs is elke maand betaalbaar, uiterlijk op dag ${day} van de maand waarop hij betrekking heeft.`,
    ],
    chargesNone:
      "Boven op de huurprijs zijn geen kosten of lasten verschuldigd.",
    chargesFixed: (amount) =>
      `Boven op de huurprijs betaalt de huurder een vast forfait van ${amount} per maand voor de kosten en lasten. Dat forfait wordt niet afgerekend tegen de werkelijke kosten.`,
    chargesProvision: (amount) =>
      `Boven op de huurprijs betaalt de huurder ${amount} per maand als voorschot op de kosten en lasten. De voorschotten worden ten minste eenmaal per jaar afgerekend tegen de werkelijke kosten, op voorlegging van de bewijsstukken.`,
    depositLines: (amount, cap, account) => [
      `De huurwaarborg bedraagt ${amount}.`,
      `Artikel 37 van het Vlaams Woninghuurdecreet beperkt de waarborg tot ${cap} maanden huur en somt de vormen op waarin hij mag worden gesteld.`,
      account === null
        ? "De partijen kiezen de vorm van de waarborg binnen die opsomming."
        : `De waarborg wordt gesteld op rekening ${account}.`,
    ],
    inventoryLines: [
      "De partijen stellen een omstandige plaatsbeschrijving op tegenspraak op, voor gezamenlijke rekening, zoals artikel 9 van het Vlaams Woninghuurdecreet voorschrijft.",
      "De plaatsbeschrijving wordt opgesteld terwijl de lokalen onbewoond zijn, of binnen de eerste maand waarin de huurder over het goed beschikt.",
      "De plaatsbeschrijving wordt bij deze overeenkomst gevoegd en samen met de overeenkomst ter registratie aangeboden.",
      "Raken de partijen het niet eens, dan kan elk van hen voor het verstrijken van die termijn bij verzoekschrift aan de vrederechter vragen een deskundige aan te stellen.",
    ],
    terminationLines: {
      residential_long: [
        "De huurder kan de overeenkomst op elk ogenblik beëindigen met een opzeggingstermijn van drie maanden.",
        "Beëindigt de huurder de overeenkomst in het eerste, het tweede of het derde jaar, dan betaalt hij een vergoeding van respectievelijk drie, twee of één maand huur (artikel 20).",
        "De verhuurder kan de overeenkomst alleen beëindigen in de gevallen die het decreet opsomt: voor eigen bewoning of die van een naaste op elk ogenblik met zes maanden opzegging (artikel 17), voor een grondige renovatie bij het einde van een driejarige periode met zes maanden opzegging (artikel 18), en zonder motief bij het einde van de eerste of de tweede driejarige periode met zes maanden opzegging en een vergoeding (artikel 19).",
      ],
      residential_short: [
        "De huurder kan de overeenkomst op elk ogenblik beëindigen met een opzeggingstermijn van drie maanden, tegen een vergoeding van anderhalve maand, één maand of een halve maand huur naargelang het jaar waarin de opzegging ingaat (artikel 21, par. 2).",
        "De verhuurder heeft geen recht op vroegtijdige beëindiging: artikel 21, par. 1, tweede lid van het Vlaams Woninghuurdecreet verklaart de artikelen 17 tot 20 niet van toepassing op een huurovereenkomst van korte duur.",
        "Elke partij kan de overeenkomst wel beëindigen tegen de afgesproken einddatum, met drie maanden opzegging.",
      ],
      residential_lifetime: [
        "De overeenkomst eindigt van rechtswege bij het overlijden van de huurder.",
        "De huurder kan de overeenkomst tijdens zijn leven beëindigen volgens artikel 20, met drie maanden opzegging en de vergoeding die dat artikel bepaalt.",
        "De wettelijke opzeggingsgronden van de verhuurder uit de artikelen 17 tot 19 zijn op een levenslange huurovereenkomst niet van toepassing, zoals artikel 23 van het Vlaams Woninghuurdecreet bepaalt.",
      ],
    },
    registrationLines: [
      "De registratie van deze overeenkomst is de verplichting van de verhuurder (artikel 11 van het Vlaams Woninghuurdecreet).",
      "De verhuurder biedt de overeenkomst en de plaatsbeschrijving binnen twee maanden na de ondertekening ter registratie aan via MyRent. De registratie van een huurovereenkomst voor de hoofdverblijfplaats is kosteloos.",
      "De kosten van een laattijdige registratie zijn volledig ten laste van de verhuurder. Zolang de overeenkomst na die termijn niet geregistreerd is, gelden de opzeggingstermijn en de vergoeding van de huurder niet.",
    ],
    annexLines: [
      "Artikel 8, 7 van het Vlaams Woninghuurdecreet vereist dat deze overeenkomst verwijst naar de toelichting die artikel 10 van datzelfde decreet voorschrijft. Deze overeenkomst verwijst er met dit beding naar.",
      "Die toelichting is een document van de Vlaamse overheid. Zij is niet in dit elektronische document opgenomen. De verhuurder bezorgt haar afzonderlijk aan de huurder.",
    ],
  },

  fr: {
    title: "Contrat de bail d'habitation de droit flamand",
    optionalClausesHeading: "Clauses complémentaires",
    signatureIntro:
      "Les parties ont lu le présent contrat et le signent par voie électronique.",
    roleLabels: { landlord: "Le bailleur", tenant: "Le preneur" },
    titles: {
      parties: "Parties",
      premises: "Le bien loué",
      duration: "Nature et durée du bail",
      rent: "Loyer",
      charges: "Frais et charges",
      deposit: "Garantie locative",
      inventory: "État des lieux",
      termination: "Fin du bail",
      registration: "Enregistrement",
      annex: "Notice explicative",
    },
    landlordHeading: "Le bailleur :",
    tenantHeading: "Le preneur :",
    domicile: (value) => `ayant son domicile à ${value}`,
    registeredOffice: (value) => `ayant son siège social à ${value}`,
    enterprise: (value) => `numéro d'entreprise ${value}`,
    register: (value) => `numéro de registre national ${value}`,
    birth: (date, place) => `date et lieu de naissance : ${date} à ${place}`,
    partiesClosing:
      "Les parties concluent le présent contrat sous le décret flamand sur le bail d'habitation du 9 novembre 2018. Le bien sert de résidence principale au preneur.",
    premisesLines: (address, description) => [
      `Le bailleur donne en location au preneur le bien situé ${address}.`,
      `La location porte sur ${description}.`,
      "Le preneur affecte le bien exclusivement au logement.",
    ],
    natureLine: {
      residential_long:
        "Le présent bail est un bail de neuf ans, tel que l'article 16 du décret flamand sur le bail d'habitation le règle.",
      residential_short:
        "Le présent bail est un bail de courte durée au sens de l'article 21 du décret flamand sur le bail d'habitation. Sa durée n'excède pas trois ans et il est prorogeable une fois par écrit dans la limite de ces trois ans.",
      residential_lifetime:
        "Le présent bail est un bail à vie au sens de l'article 23 du décret flamand sur le bail d'habitation. Il prend fin de plein droit au décès du preneur.",
    },
    startLine: (date) => `Le bail prend cours le ${date}.`,
    endLine: (date) => `Le bail se termine le ${date}.`,
    rentLines: (rent, day) => [
      `Le loyer s'élève à ${rent} par mois.`,
      `Le loyer est payable chaque mois, au plus tard le jour ${day} du mois auquel il se rapporte.`,
    ],
    chargesNone: "Aucun frais ni aucune charge n'est dû en plus du loyer.",
    chargesFixed: (amount) =>
      `En plus du loyer, le preneur paie un forfait fixe de ${amount} par mois pour les frais et les charges. Ce forfait ne fait l'objet d'aucun décompte par rapport aux frais réels.`,
    chargesProvision: (amount) =>
      `En plus du loyer, le preneur paie ${amount} par mois à titre de provision sur les frais et les charges. Les provisions font l'objet d'un décompte au moins une fois par an par rapport aux frais réels, pièces justificatives à l'appui.`,
    depositLines: (amount, cap, account) => [
      `La garantie locative s'élève à ${amount}.`,
      `L'article 37 du décret flamand sur le bail d'habitation limite la garantie à ${cap} mois de loyer et énumère les formes sous lesquelles elle peut être constituée.`,
      account === null
        ? "Les parties choisissent la forme de la garantie parmi celles que cette énumération prévoit."
        : `La garantie est constituée sur le compte ${account}.`,
    ],
    inventoryLines: [
      "Les parties dressent un état des lieux détaillé, contradictoirement et à frais communs, comme l'article 9 du décret flamand sur le bail d'habitation le prescrit.",
      "L'état des lieux est dressé pendant que les locaux sont inoccupés, ou dans le premier mois au cours duquel le preneur dispose du bien.",
      "L'état des lieux est joint au présent contrat et présenté à l'enregistrement avec lui.",
      "À défaut d'accord entre les parties, chacune peut, avant l'expiration de ce délai, demander au juge de paix par requête de désigner un expert.",
    ],
    terminationLines: {
      residential_long: [
        "Le preneur peut mettre fin au bail à tout moment moyennant un congé de trois mois.",
        "S'il y met fin au cours de la première, de la deuxième ou de la troisième année, il paie une indemnité de trois, deux ou un mois de loyer respectivement (article 20).",
        "Le bailleur ne peut mettre fin au bail que dans les cas que le décret énumère : pour occupation personnelle ou par un proche à tout moment moyennant six mois de congé (article 17), pour une rénovation lourde à la fin d'un triennat moyennant six mois de congé (article 18), et sans motif à la fin du premier ou du deuxième triennat moyennant six mois de congé et une indemnité (article 19).",
      ],
      residential_short: [
        "Le preneur peut mettre fin au bail à tout moment moyennant un congé de trois mois, contre une indemnité d'un mois et demi, d'un mois ou d'un demi mois de loyer selon l'année au cours de laquelle le congé prend cours (article 21, par. 2).",
        "Le bailleur n'a aucun droit de résiliation anticipée : l'article 21, par. 1, alinéa 2 du décret flamand sur le bail d'habitation rend les articles 17 à 20 inapplicables au bail de courte durée.",
        "Chaque partie peut en revanche mettre fin au bail pour la date de fin convenue, moyennant un congé de trois mois.",
      ],
      residential_lifetime: [
        "Le bail prend fin de plein droit au décès du preneur.",
        "Le preneur peut y mettre fin de son vivant selon l'article 20, moyennant un congé de trois mois et l'indemnité que cet article prévoit.",
        "Les motifs légaux de congé du bailleur des articles 17 à 19 ne s'appliquent pas à un bail à vie, comme l'article 23 du décret flamand sur le bail d'habitation le prévoit.",
      ],
    },
    registrationLines: [
      "L'enregistrement du présent contrat est l'obligation du bailleur (article 11 du décret flamand sur le bail d'habitation).",
      "Le bailleur présente le contrat et l'état des lieux à l'enregistrement dans les deux mois de la signature, par MyRent. L'enregistrement d'un bail de résidence principale est gratuit.",
      "Les frais d'un enregistrement tardif sont entièrement à charge du bailleur. Tant que le contrat n'est pas enregistré après ce délai, le délai de congé et l'indemnité du preneur ne s'appliquent pas.",
    ],
    annexLines: [
      "L'article 8, 7 du décret flamand sur le bail d'habitation exige que le présent contrat renvoie à la notice explicative que l'article 10 du même décret prescrit. Le présent contrat y renvoie par la présente clause.",
      "Cette notice explicative est un document de l'autorité flamande. Elle n'est pas reprise dans le présent document électronique. Le bailleur la remet au preneur séparément.",
    ],
  },

  de: {
    title: "Wohnungsmietvertrag nach flämischem Recht",
    optionalClausesHeading: "Zusätzliche Klauseln",
    signatureIntro:
      "Die Parteien haben diesen Vertrag gelesen und unterzeichnen ihn elektronisch.",
    roleLabels: { landlord: "Der Vermieter", tenant: "Der Mieter" },
    titles: {
      parties: "Parteien",
      premises: "Die Mietsache",
      duration: "Art und Dauer des Vertrags",
      rent: "Miete",
      charges: "Kosten und Lasten",
      deposit: "Mietkaution",
      inventory: "Wohnungsbeschreibung",
      termination: "Beendigung des Vertrags",
      registration: "Registrierung",
      annex: "Erläuternde Anlage zum Mietvertrag",
    },
    landlordHeading: "Der Vermieter:",
    tenantHeading: "Der Mieter:",
    domicile: (value) => `wohnhaft in ${value}`,
    registeredOffice: (value) => `mit Gesellschaftssitz in ${value}`,
    enterprise: (value) => `Unternehmensnummer ${value}`,
    register: (value) => `Nationalregisternummer ${value}`,
    birth: (date, place) => `geboren am ${date} in ${place}`,
    partiesClosing:
      "Die Parteien schließen diesen Vertrag unter dem flämischen Wohnungsmietdekret vom 9. November 2018. Die Mietsache dient dem Mieter als Hauptwohnsitz.",
    premisesLines: (address, description) => [
      `Der Vermieter vermietet dem Mieter die Immobilie in ${address}.`,
      `Die Vermietung umfasst ${description}.`,
      "Der Mieter nutzt die Mietsache ausschließlich zu Wohnzwecken.",
    ],
    natureLine: {
      residential_long:
        "Dieser Vertrag ist ein Mietvertrag über neun Jahre, wie ihn Artikel 16 des flämischen Wohnungsmietdekrets regelt.",
      residential_short:
        "Dieser Vertrag ist ein Mietvertrag von kurzer Dauer im Sinne von Artikel 21 des flämischen Wohnungsmietdekrets. Er dauert höchstens drei Jahre und ist innerhalb dieser drei Jahre einmal schriftlich verlängerbar.",
      residential_lifetime:
        "Dieser Vertrag ist ein lebenslanger Mietvertrag im Sinne von Artikel 23 des flämischen Wohnungsmietdekrets. Er endet von Rechts wegen mit dem Tod des Mieters.",
    },
    startLine: (date) => `Die Miete beginnt am ${date}.`,
    endLine: (date) => `Die Miete endet am ${date}.`,
    rentLines: (rent, day) => [
      `Die Miete beträgt ${rent} pro Monat.`,
      `Die Miete ist monatlich zahlbar, spätestens am Tag ${day} des Monats, auf den sie sich bezieht.`,
    ],
    chargesNone: "Über die Miete hinaus sind keine Kosten und Lasten geschuldet.",
    chargesFixed: (amount) =>
      `Über die Miete hinaus zahlt der Mieter eine feste Pauschale von ${amount} pro Monat für die Kosten und Lasten. Diese Pauschale wird nicht gegen die tatsächlichen Kosten abgerechnet.`,
    chargesProvision: (amount) =>
      `Über die Miete hinaus zahlt der Mieter ${amount} pro Monat als Vorschuss auf die Kosten und Lasten. Die Vorschüsse werden mindestens einmal jährlich gegen die tatsächlichen Kosten abgerechnet, unter Vorlage der Belege.`,
    depositLines: (amount, cap, account) => [
      `Die Mietkaution beträgt ${amount}.`,
      `Artikel 37 des flämischen Wohnungsmietdekrets begrenzt die Kaution auf ${cap} Monatsmieten und zählt die Formen auf, in denen sie gestellt werden darf.`,
      account === null
        ? "Die Parteien wählen die Form der Kaution aus dieser Aufzählung."
        : `Die Kaution wird auf das Konto ${account} gestellt.`,
    ],
    inventoryLines: [
      "Die Parteien erstellen eine ausführliche Wohnungsbeschreibung im Widerspruchsverfahren und auf gemeinsame Rechnung, wie Artikel 9 des flämischen Wohnungsmietdekrets es vorschreibt.",
      "Die Wohnungsbeschreibung wird erstellt, während die Räume unbewohnt sind, oder im ersten Monat, in dem der Mieter über die Mietsache verfügt.",
      "Die Wohnungsbeschreibung wird diesem Vertrag beigefügt und gemeinsam mit ihm zur Registrierung vorgelegt.",
      "Einigen sich die Parteien nicht, so kann jede von ihnen vor Ablauf dieser Frist beim Friedensrichter durch Antragsschrift die Bestellung eines Sachverständigen beantragen.",
    ],
    terminationLines: {
      residential_long: [
        "Der Mieter kann den Vertrag jederzeit mit einer Kündigungsfrist von drei Monaten beenden.",
        "Beendet er ihn im ersten, im zweiten oder im dritten Jahr, so zahlt er eine Entschädigung von drei, zwei beziehungsweise einer Monatsmiete (Artikel 20).",
        "Der Vermieter kann den Vertrag nur in den Fällen beenden, die das Dekret aufzählt: zur Eigennutzung oder zur Nutzung durch einen Angehörigen jederzeit mit sechs Monaten Kündigungsfrist (Artikel 17), für eine umfassende Renovierung zum Ende eines Dreijahreszeitraums mit sechs Monaten Kündigungsfrist (Artikel 18) und ohne Begründung zum Ende des ersten oder des zweiten Dreijahreszeitraums mit sechs Monaten Kündigungsfrist und einer Entschädigung (Artikel 19).",
      ],
      residential_short: [
        "Der Mieter kann den Vertrag jederzeit mit einer Kündigungsfrist von drei Monaten beenden, gegen eine Entschädigung von anderthalb Monatsmieten, einer Monatsmiete oder einer halben Monatsmiete je nach dem Jahr, in dem die Kündigung zu laufen beginnt (Artikel 21, Par. 2).",
        "Der Vermieter hat kein Recht auf vorzeitige Beendigung: Artikel 21, Par. 1, Absatz 2 des flämischen Wohnungsmietdekrets erklärt die Artikel 17 bis 20 auf einen Mietvertrag von kurzer Dauer für nicht anwendbar.",
        "Jede Partei kann den Vertrag dagegen zum vereinbarten Enddatum mit drei Monaten Kündigungsfrist beenden.",
      ],
      residential_lifetime: [
        "Der Vertrag endet von Rechts wegen mit dem Tod des Mieters.",
        "Der Mieter kann ihn zu Lebzeiten nach Artikel 20 beenden, mit drei Monaten Kündigungsfrist und der dort vorgesehenen Entschädigung.",
        "Die gesetzlichen Kündigungsgründe des Vermieters aus den Artikeln 17 bis 19 gelten für einen lebenslangen Mietvertrag nicht, wie Artikel 23 des flämischen Wohnungsmietdekrets bestimmt.",
      ],
    },
    registrationLines: [
      "Die Registrierung dieses Vertrags ist Pflicht des Vermieters (Artikel 11 des flämischen Wohnungsmietdekrets).",
      "Der Vermieter legt den Vertrag und die Wohnungsbeschreibung innerhalb von zwei Monaten nach der Unterzeichnung über MyRent zur Registrierung vor. Die Registrierung eines Hauptwohnsitzmietvertrags ist kostenlos.",
      "Die Kosten einer verspäteten Registrierung trägt allein der Vermieter. Solange der Vertrag nach Ablauf dieser Frist nicht registriert ist, gelten die Kündigungsfrist und die Entschädigung des Mieters nicht.",
    ],
    annexLines: [
      "Artikel 8 Nr. 7 des flämischen Wohnungsmietdekrets verlangt, dass dieser Vertrag auf die erläuternde Anlage verweist, die Artikel 10 desselben Dekrets vorschreibt. Dieser Vertrag verweist mit dieser Klausel darauf.",
      "Diese erläuternde Anlage ist ein Dokument der flämischen Behörde. Sie ist in diesem elektronischen Dokument nicht enthalten. Der Vermieter händigt sie dem Mieter gesondert aus.",
    ],
  },

  en: {
    title: "Residential lease under Flemish law",
    optionalClausesHeading: "Additional clauses",
    signatureIntro:
      "The parties have read this agreement and sign it electronically.",
    roleLabels: { landlord: "The landlord", tenant: "The tenant" },
    titles: {
      parties: "Parties",
      premises: "The let property",
      duration: "Nature and duration of the lease",
      rent: "Rent",
      charges: "Costs and charges",
      deposit: "Rental deposit",
      inventory: "Inventory of fixtures",
      termination: "Ending the lease",
      registration: "Registration",
      annex: "Explanatory note to the lease",
    },
    landlordHeading: "The landlord:",
    tenantHeading: "The tenant:",
    domicile: (value) => `resident at ${value}`,
    registeredOffice: (value) => `with its registered office at ${value}`,
    enterprise: (value) => `enterprise number ${value}`,
    register: (value) => `national register number ${value}`,
    birth: (date, place) => `born on ${date} in ${place}`,
    partiesClosing:
      "The parties conclude this agreement under the Flemish Residential Lease Decree of 9 November 2018. The property serves as the tenant's main residence.",
    premisesLines: (address, description) => [
      `The landlord lets to the tenant the property at ${address}.`,
      `The letting covers ${description}.`,
      "The tenant uses the property as a dwelling only.",
    ],
    natureLine: {
      residential_long:
        "This agreement is a nine year lease, as article 16 of the Flemish Residential Lease Decree governs it.",
      residential_short:
        "This agreement is a short lease within the meaning of article 21 of the Flemish Residential Lease Decree. It runs for three years at most and may be extended once in writing within those same three years.",
      residential_lifetime:
        "This agreement is a lifetime lease within the meaning of article 23 of the Flemish Residential Lease Decree. It ends by operation of law on the tenant's death.",
    },
    startLine: (date) => `The lease takes effect on ${date}.`,
    endLine: (date) => `The lease ends on ${date}.`,
    rentLines: (rent, day) => [
      `The rent is ${rent} per month.`,
      `The rent is payable monthly, by day ${day} of the month to which it relates at the latest.`,
    ],
    chargesNone: "No costs or charges are due on top of the rent.",
    chargesFixed: (amount) =>
      `On top of the rent the tenant pays a fixed lump sum of ${amount} per month for the costs and charges. That lump sum is not settled against the actual costs.`,
    chargesProvision: (amount) =>
      `On top of the rent the tenant pays ${amount} per month as an advance payment towards the costs and charges. The advance payments are settled against the actual costs at least once a year, on production of the supporting documents.`,
    depositLines: (amount, cap, account) => [
      `The rental deposit is ${amount}.`,
      `Article 37 of the Flemish Residential Lease Decree caps the deposit at ${cap} months of rent and lists the forms in which it may be lodged.`,
      account === null
        ? "The parties choose the form of the deposit from that list."
        : `The deposit is lodged on account ${account}.`,
    ],
    inventoryLines: [
      "The parties draw up a detailed inventory of fixtures, contradictorily and at joint cost, as article 9 of the Flemish Residential Lease Decree requires.",
      "The inventory is drawn up while the premises are unoccupied, or within the first month in which the tenant has the property at their disposal.",
      "The inventory is annexed to this agreement and presented for registration together with it.",
      "If the parties cannot agree, either of them may, before that deadline expires, ask the justice of the peace by petition to appoint an expert.",
    ],
    terminationLines: {
      residential_long: [
        "The tenant may end the lease at any time on three months notice.",
        "If the tenant ends it in the first, the second or the third year, the tenant pays an indemnity of three, two or one month of rent respectively (article 20).",
        "The landlord may end the lease only in the cases the decree lists: for occupation by the landlord or a close relative at any time on six months notice (article 17), for heavy renovation at the end of a three year period on six months notice (article 18), and without motive at the end of the first or the second three year period on six months notice and against an indemnity (article 19).",
      ],
      residential_short: [
        "The tenant may end the lease at any time on three months notice, against an indemnity of one and a half months, one month or half a month of rent depending on the year in which the notice starts to run (article 21, par. 2).",
        "The landlord has no right of early termination: article 21, par. 1, second paragraph of the Flemish Residential Lease Decree disapplies articles 17 to 20 to a short lease.",
        "Either party may, however, end the lease as at the agreed end date, on three months notice.",
      ],
      residential_lifetime: [
        "The lease ends by operation of law on the tenant's death.",
        "The tenant may end it during their lifetime under article 20, on three months notice and against the indemnity that article sets.",
        "The landlord's statutory grounds for notice in articles 17 to 19 do not apply to a lifetime lease, as article 23 of the Flemish Residential Lease Decree provides.",
      ],
    },
    registrationLines: [
      "Registering this agreement is the landlord's own duty (article 11 of the Flemish Residential Lease Decree).",
      "The landlord presents the agreement and the inventory for registration within two months of signing, through MyRent. Registering a main residence lease is free of charge.",
      "The cost of late registration falls entirely on the landlord. While the agreement is unregistered after that deadline, the tenant's notice period and indemnity do not apply.",
    ],
    annexLines: [
      "Article 8, 7 of the Flemish Residential Lease Decree requires this agreement to refer to the explanatory note that article 10 of the same decree prescribes. This agreement refers to it by this clause.",
      "That explanatory note is a document of the Flemish authorities. It is not included in this electronic document. The landlord hands it to the tenant separately.",
    ],
  },
};

/** Given names without a gap where the second one was confirmed absent. */
function fullName(party: LeaseParty): string {
  const given = [party.firstName, party.secondGivenName]
    .filter((part) => (part ?? "").trim() !== "")
    .join(" ");
  return `${given} ${party.lastName}`.trim();
}

/**
 * One party as art. 8 wants it: both given names, the domicile, and the
 * national register number or, failing that, the date and place of birth.
 */
function partyLine(
  party: LeaseParty,
  copy: FlandersCopy,
  language: LetterLanguage,
): string {
  const parts: string[] = [];
  if (party.companyName) {
    parts.push(party.companyName);
    if (party.domicile) parts.push(copy.registeredOffice(party.domicile));
    if (party.enterpriseNumber)
      parts.push(copy.enterprise(party.enterpriseNumber));
    return `${parts.join(", ")}.`;
  }
  parts.push(fullName(party));
  if (party.domicile) parts.push(copy.domicile(party.domicile));
  if (party.nationalRegister) {
    parts.push(copy.register(party.nationalRegister));
  } else if (party.birthDate && party.birthPlace) {
    parts.push(
      copy.birth(formatLongDate(party.birthDate, language), party.birthPlace),
    );
  }
  return `${parts.join(", ")}.`;
}

function chargesParagraph(
  params: LeaseDocumentParams,
  copy: FlandersCopy,
): string {
  if (params.money.monthlyCharges <= 0) return copy.chargesNone;
  const amount = formatEur(params.money.monthlyCharges);
  // The billing method is never assumed: the builder refuses a lease whose
  // charges have no answered chargesType before this function is reached.
  return params.money.chargesType === "provision"
    ? copy.chargesProvision(amount)
    : copy.chargesFixed(amount);
}

function flandersArticles(
  params: LeaseDocumentParams,
  copy: FlandersCopy,
  language: LetterLanguage,
): LeaseArticle[] {
  const leaseType = params.leaseType as ResidentialType;
  const capMonths = depositCapMonths(
    params.region,
    params.leaseType,
    params.signingDate,
  );

  const partyLines: string[] = [copy.landlordHeading];
  partyLines.push(partyLine(params.landlord, copy, language));
  partyLines.push(copy.tenantHeading);
  for (const tenant of params.tenants) {
    partyLines.push(partyLine(tenant, copy, language));
  }
  partyLines.push(copy.partiesClosing);

  const durationLines: string[] = [copy.natureLine[leaseType]];
  durationLines.push(copy.startLine(formatLongDate(params.startDate, language)));
  if (params.endDate) {
    durationLines.push(copy.endLine(formatLongDate(params.endDate, language)));
  }

  return [
    { title: copy.titles.parties, paragraphs: partyLines },
    {
      title: copy.titles.premises,
      paragraphs: copy.premisesLines(
        params.premises.addressLines.join(", "),
        params.premises.description ?? "",
      ),
    },
    { title: copy.titles.duration, paragraphs: durationLines },
    {
      title: copy.titles.rent,
      paragraphs: copy.rentLines(
        formatEur(params.money.monthlyRent),
        String(params.money.paymentDay),
      ),
    },
    {
      title: copy.titles.charges,
      paragraphs: [chargesParagraph(params, copy)],
    },
    {
      title: copy.titles.deposit,
      paragraphs: copy.depositLines(
        formatEur(params.money.deposit),
        String(capMonths ?? 3),
        params.money.depositAccount,
      ),
    },
    { title: copy.titles.inventory, paragraphs: copy.inventoryLines },
    {
      title: copy.titles.termination,
      paragraphs: copy.terminationLines[leaseType],
    },
    { title: copy.titles.registration, paragraphs: copy.registrationLines },
    { title: copy.titles.annex, paragraphs: copy.annexLines },
  ];
}

function content(language: LetterLanguage): RegionLeaseContent {
  const copy = FLANDERS_COPY[language];
  return {
    title: copy.title,
    articles: (params) => flandersArticles(params, copy, language),
    signatureIntro: copy.signatureIntro,
    roleLabels: copy.roleLabels,
    optionalClausesHeading: copy.optionalClausesHeading,
  };
}

export const FLANDERS_LEASE: RegionLeaseText = {
  nl: content("nl"),
  fr: content("fr"),
  de: content("de"),
  en: content("en"),
};
