/**
 * The optional clause wording for a Walloon lease, in four languages.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock.
 * It holds Walloon wording only, drafted against the decret du 15 mars 2018
 * relatif au bail d'habitation as amended. Nothing here is adapted from
 * another region's module: Wallonia has its own statute, and two of its rules
 * (art. 27 on the joint expert and art. 25/1 on third party costs) have no
 * counterpart elsewhere.
 *
 * The wording is a draft. The owner approves it per language before any
 * generated lease reaches a real tenant.
 *
 * `{expert}` is replaced with the appointed expert's name by `clauseText`.
 *
 * The entries for clauses that are void or not offered on a Walloon lease exist
 * so that every clause id has an entry in every language. They are never
 * printed: `selectPrintableClauses` refuses them before any text is looked up.
 */

import type { RegionClauseText } from "./leaseClauseText";

export const WALLONIA_CLAUSE_TEXT: RegionClauseText = {
  pets_banned: {
    nl: {
      title: "Dieren in de woning",
      paragraphs: [
        "Het is de huurder niet toegestaan dieren te houden in de gehuurde woning.",
        "Wenst de huurder een dier tijdelijk onder te brengen, dan vraagt hij daarvoor het voorafgaand schriftelijk akkoord van de verhuurder.",
      ],
    },
    fr: {
      title: "Animaux dans le logement",
      paragraphs: [
        "Il n'est pas permis au preneur de détenir des animaux dans le logement loué.",
        "Si le preneur souhaite héberger un animal à titre temporaire, il sollicite au préalable l'accord écrit du bailleur.",
      ],
    },
    de: {
      title: "Tiere in der Wohnung",
      paragraphs: [
        "Dem Mieter ist es nicht gestattet, Tiere in der gemieteten Wohnung zu halten.",
        "Möchte der Mieter ein Tier vorübergehend aufnehmen, so ersucht er zuvor um die schriftliche Zustimmung des Vermieters.",
      ],
    },
    en: {
      title: "Animals in the dwelling",
      paragraphs: [
        "The tenant is not permitted to keep animals in the let dwelling.",
        "Should the tenant wish to house an animal for a time, the tenant first seeks the landlord's written agreement.",
      ],
    },
  },

  pets_conditional: {
    nl: {
      title: "Dieren toegelaten, zonder hinder en zonder schade",
      paragraphs: [
        "Dieren zijn in de gehuurde woning toegelaten voor zover zij geen hinder berokkenen aan de verhuurder, aan de buren of aan de andere bewoners van het gebouw, en voor zover zij de woning niet beschadigen.",
        "Rekening houdend met de aard en de oppervlakte van de woning kunnen de partijen het aantal dieren of de toegelaten soorten begrenzen; die begrenzing wordt in de overeenkomst opgenomen.",
        "Schade die door een dier van de huurder wordt veroorzaakt, komt bij het einde van de huur voor zijn rekening en geldt niet als normale slijtage.",
      ],
    },
    fr: {
      title: "Animaux admis, sans trouble ni dégradation",
      paragraphs: [
        "Les animaux sont admis dans le logement loué pour autant qu'ils n'occasionnent aucun trouble au bailleur, aux voisins ou aux autres occupants de l'immeuble, et pour autant qu'ils ne dégradent pas le logement.",
        "Compte tenu de la nature et de la superficie du logement, les parties peuvent plafonner le nombre d'animaux ou les espèces admises; ce plafond est repris dans le bail.",
        "Les dégradations occasionnées par un animal du preneur sont à sa charge à la fin du bail et ne constituent pas une usure normale.",
      ],
    },
    de: {
      title: "Tiere zugelassen, ohne Störung und ohne Beschädigung",
      paragraphs: [
        "Tiere sind in der gemieteten Wohnung zugelassen, sofern sie dem Vermieter, den Nachbarn oder den übrigen Bewohnern des Gebäudes keine Störung verursachen und sofern sie die Wohnung nicht beschädigen.",
        "Unter Berücksichtigung der Beschaffenheit und der Fläche der Wohnung können die Parteien die Zahl der Tiere oder die zugelassenen Arten begrenzen; diese Begrenzung wird in den Vertrag aufgenommen.",
        "Beschädigungen durch ein Tier des Mieters gehen bei Vertragsende zu seinen Lasten und gelten nicht als normale Abnutzung.",
      ],
    },
    en: {
      title: "Animals allowed, without disturbance or damage",
      paragraphs: [
        "Animals are allowed in the let dwelling provided they cause no disturbance to the landlord, to the neighbours or to the other occupants of the building, and provided they do not damage the dwelling.",
        "Having regard to the nature and the floor area of the dwelling, the parties may cap the number of animals or the species allowed; that cap is written into the lease.",
        "Damage caused by an animal of the tenant falls to the tenant at the end of the lease and does not count as normal wear.",
      ],
    },
  },

  tenant_year_one_no_indemnity: {
    nl: {
      title: "Opzegging door de huurder tijdens de eerste driejarige periode",
      paragraphs: [
        "Overeenkomstig artikel 55, paragraaf 5, van het decreet van 15 maart 2018 kan de huurder de overeenkomst te allen tijde beëindigen mits een opzeggingstermijn van drie maanden.",
        "De verhuurder doet afstand van de vergoeding die hem op grond van diezelfde bepaling toekomt wanneer de opzegging uitwerking heeft in het eerste jaar van de overeenkomst.",
        "Enkel de vergoeding valt weg. De opzeggingstermijn en de vorm van de opzegging blijven onveranderd.",
      ],
    },
    fr: {
      title: "Congé du preneur durant le premier triennat",
      paragraphs: [
        "Conformément à l'article 55, paragraphe 5, du décret du 15 mars 2018, le preneur peut résilier le bail à tout moment moyennant un préavis de trois mois.",
        "Le bailleur renonce à l'indemnité qui lui revient en vertu de cette même disposition lorsque le congé sort ses effets durant la première année du bail.",
        "Seule l'indemnité disparaît. Le délai et la forme du congé demeurent inchangés.",
      ],
    },
    de: {
      title: "Kündigung durch den Mieter im ersten Dreijahreszeitraum",
      paragraphs: [
        "Gemäss Artikel 55 Paragraf 5 des Dekrets vom 15. März 2018 kann der Mieter den Vertrag jederzeit mit einer Frist von drei Monaten kündigen.",
        "Der Vermieter verzichtet auf die Entschädigung, die ihm nach derselben Bestimmung zusteht, wenn die Kündigung im ersten Vertragsjahr wirksam wird.",
        "Es entfällt allein die Entschädigung. Frist und Form der Kündigung bleiben unverändert.",
      ],
    },
    en: {
      title: "Notice by the tenant during the first three year period",
      paragraphs: [
        "Under article 55, paragraph 5, of the decree of 15 March 2018, the tenant may end the lease at any time on three months' notice.",
        "The landlord waives the indemnity due under that same provision where the notice takes effect during the first year of the lease.",
        "The indemnity alone falls away. The notice period and the form of the notice are unchanged.",
      ],
    },
  },

  landlord_year_one_exit: {
    nl: {
      title: "Beëindiging door de verhuurder tijdens het eerste jaar",
      paragraphs: [
        "Deze clausule is op een Waalse huurovereenkomst nietig: artikel 55 somt de opzeggingsgronden van de verhuurder limitatief op en laat de partijen toe die te beperken, niet uit te breiden. Zij wordt nooit afgedrukt en staat hier enkel opdat elke clausule in elke taal een ingang zou hebben.",
      ],
    },
    fr: {
      title: "Congé du bailleur durant la première année",
      paragraphs: [
        "Cette clause est nulle dans un bail wallon: l'article 55 énumère limitativement les motifs de congé du bailleur et permet aux parties de les limiter, non de les étendre. Elle n'est jamais imprimée et ne figure ici que pour que chaque clause dispose d'une entrée dans chaque langue.",
      ],
    },
    de: {
      title: "Kündigung durch den Vermieter im ersten Jahr",
      paragraphs: [
        "Diese Klausel ist in einem wallonischen Mietvertrag nichtig: Artikel 55 zählt die Kündigungsgründe des Vermieters abschliessend auf und erlaubt den Parteien, sie zu begrenzen, nicht sie zu erweitern. Sie wird nie gedruckt und steht hier nur, damit jede Klausel in jeder Sprache einen Eintrag hat.",
      ],
    },
    en: {
      title: "Termination by the landlord during the first year",
      paragraphs: [
        "This clause is void in a Walloon lease: article 55 lists the landlord's grounds for termination exhaustively and lets the parties narrow them, not widen them. It is never printed and appears here only so that every clause has an entry in every language.",
      ],
    },
  },

  inventory_fixed_expert: {
    nl: {
      title:
        "Gezamenlijk aangestelde deskundige voor de twee plaatsbeschrijvingen",
      paragraphs: [
        "De verhuurder en de huurder stellen {expert} gezamenlijk aan, in de zin van artikel 27, paragraaf 1, van het decreet van 15 maart 2018, voor het opmaken van de plaatsbeschrijving bij intrede en van die bij uittrede. {expert} handelt voor de twee partijen samen.",
        "De erelonen en de kosten van die tussenkomst worden gedragen voor gemeenschappelijke rekening en voor gelijke delen. Die verdeling is bedongen omdat artikel 25/1 elke clausule die de kosten van de tussenkomst van een derde ten laste van de huurder legt voor niet geschreven houdt, tenzij de huurder zelf de opdrachtgever is.",
        "De plaatsbeschrijving bij intrede wordt opgemaakt terwijl de woning nog niet betrokken is, of tijdens de eerste maand van de bewoning. De partijen kunnen beide, overeenkomstig artikel 27, paragraaf 4, een tegensprekelijke plaatsbeschrijving bij uittrede vragen; ook die komt aan {expert} toe.",
        "Blijkt {expert} niet meer beschikbaar, of is de activiteit stopgezet op het ogenblik waarop een plaatsbeschrijving moet worden opgemaakt, dan stellen de partijen binnen vijftien dagen samen een andere deskundige aan. Blijft een akkoord uit, dan vat de meest gerede partij de vrederechter aan, voor de plaatsbeschrijving bij intrede binnen de maand van de bewoning.",
        "De vaststellingen van {expert} gelden tussen de partijen. De rechter kan ze terzijde schuiven in geval van een kennelijke vergissing of van een onbillijke beoordeling.",
      ],
    },
    fr: {
      title: "Expert désigné conjointement pour les deux états des lieux",
      paragraphs: [
        "Le bailleur et le preneur désignent conjointement {expert}, au sens de l'article 27, paragraphe 1er, du décret du 15 mars 2018, pour dresser l'état des lieux d'entrée et celui de sortie. {expert} agit pour les deux parties ensemble.",
        "Les honoraires et les frais de cette intervention sont supportés à frais communs et à parts égales. Cette répartition est stipulée parce que l'article 25/1 répute non écrite toute clause mettant à charge du preneur les frais d'intervention d'un tiers, sauf si le preneur est lui-même le commanditaire.",
        "L'état des lieux d'entrée est dressé alors que le logement n'est pas encore occupé, ou durant le premier mois de l'occupation. Chaque partie peut, conformément à l'article 27, paragraphe 4, requérir un état des lieux de sortie contradictoire; celui-ci revient également à {expert}.",
        "Si {expert} se révèle indisponible, ou a cessé son activité au moment où un état des lieux doit être dressé, les parties désignent ensemble un autre expert dans les quinze jours. À défaut d'accord, la partie la plus diligente saisit le juge de paix, pour l'état des lieux d'entrée dans le mois de l'occupation.",
        "Les constatations de {expert} valent entre les parties. Le juge peut les écarter en cas d'erreur manifeste ou d'appréciation inéquitable.",
      ],
    },
    de: {
      title: "Gemeinsam bestellter Sachverständiger für beide Zustandsberichte",
      paragraphs: [
        "Der Vermieter und der Mieter bestellen gemeinsam {expert} im Sinne von Artikel 27 Paragraf 1 des Dekrets vom 15. März 2018, um den Zustandsbericht beim Einzug und jenen beim Auszug aufzunehmen. {expert} handelt für beide Parteien zusammen.",
        "Die Honorare und die Kosten dieser Tätigkeit werden auf gemeinsame Rechnung und zu gleichen Teilen getragen. Diese Aufteilung ist vereinbart, weil Artikel 25/1 jede Klausel als nicht geschrieben ansieht, die dem Mieter die Kosten der Tätigkeit eines Dritten auferlegt, es sei denn, der Mieter ist selbst der Auftraggeber.",
        "Der Zustandsbericht beim Einzug wird aufgenommen, solange die Wohnung noch nicht bezogen ist, oder im ersten Monat der Nutzung. Jede Partei kann nach Artikel 27 Paragraf 4 einen im Beisein beider Parteien aufgenommenen Auszugsbericht verlangen; auch dieser obliegt {expert}.",
        "Erweist sich {expert} als nicht mehr verfügbar oder ist die Tätigkeit eingestellt, wenn ein Zustandsbericht aufzunehmen ist, so bestellen die Parteien binnen fünfzehn Tagen gemeinsam einen anderen Sachverständigen. Bleibt eine Einigung aus, so ruft die zuerst handelnde Partei den Friedensrichter an, für den Einzugsbericht binnen eines Monats der Nutzung.",
        "Die Feststellungen von {expert} gelten zwischen den Parteien. Das Gericht kann sie bei einem offensichtlichen Irrtum oder bei einer unbilligen Beurteilung beiseitelassen.",
      ],
    },
    en: {
      title: "Expert appointed jointly for both inventories",
      paragraphs: [
        "The landlord and the tenant jointly appoint {expert}, within the meaning of article 27, paragraph 1, of the decree of 15 March 2018, to draw up the entry inventory and the exit inventory. {expert} acts for both parties together.",
        "The fees and costs of that intervention are borne at common cost and in equal shares. That split is stipulated because article 25/1 deems unwritten any clause charging a third party's intervention costs to the tenant, unless the tenant commissioned the intervention.",
        "The entry inventory is drawn up while the dwelling is still unoccupied, or during the first month of occupation. Either party may, under article 27, paragraph 4, require a contradictory exit inventory; that one also falls to {expert}.",
        "Should {expert} prove no longer available, or have ceased trading when an inventory falls due, the parties jointly appoint another expert within fifteen days. Failing agreement, the more diligent party applies to the justice of the peace, for the entry inventory within the month of occupation.",
        "The findings of {expert} hold between the parties. A court may set them aside in the event of a manifest error or of an unfair appraisal.",
      ],
    },
  },

  subletting_banned: {
    nl: {
      title: "Verbod op onderhuur en op overdracht van de huur",
      paragraphs: [
        "De huurder mag de woning niet geheel of gedeeltelijk onderverhuren en zijn huur niet overdragen zonder het voorafgaand en schriftelijk akkoord van de verhuurder.",
        "Een akkoord dat voor één bepaalde onderhuurder wordt gegeven, geldt niet voor een volgende, en de huurder blijft tegenover de verhuurder gehouden tot alle verbintenissen van de overeenkomst.",
      ],
    },
    fr: {
      title: "Interdiction de la sous-location et de la cession de bail",
      paragraphs: [
        "Le preneur ne peut sous-louer le logement en tout ou en partie ni céder son bail sans l'accord préalable et écrit du bailleur.",
        "Un accord donné pour un sous-locataire déterminé ne vaut pas pour un suivant, et le preneur reste tenu envers le bailleur de l'ensemble des obligations du bail.",
      ],
    },
    de: {
      title: "Verbot der Untervermietung und der Mietübertragung",
      paragraphs: [
        "Der Mieter darf die Wohnung weder ganz noch teilweise untervermieten noch seine Miete übertragen ohne die vorherige und schriftliche Zustimmung des Vermieters.",
        "Eine für einen bestimmten Untermieter erteilte Zustimmung gilt nicht für einen weiteren, und der Mieter bleibt dem Vermieter gegenüber zu sämtlichen Vertragspflichten verpflichtet.",
      ],
    },
    en: {
      title: "Subletting and assignment of the lease prohibited",
      paragraphs: [
        "The tenant may not sublet the dwelling in whole or in part, nor assign the lease, without the landlord's prior written agreement.",
        "An agreement given for one named subtenant does not carry over to the next, and the tenant remains bound to the landlord for all the obligations of the lease.",
      ],
    },
  },

  tenant_insurance: {
    nl: {
      title: "Verzekering van de huurdersaansprakelijkheid",
      paragraphs: [
        "De huurder verzekert zijn aansprakelijkheid voor brand en voor waterschade bij een in België toegelaten verzekeraar, en houdt die dekking aan tot de teruggave van de sleutels.",
        "Op eerste verzoek van de verhuurder, en in elk geval jaarlijks, legt de huurder het bewijs van de dekking en van de betaling van de premie voor.",
      ],
    },
    fr: {
      title: "Assurance de la responsabilité locative",
      paragraphs: [
        "Le preneur assure sa responsabilité en matière d'incendie et de dégâts des eaux auprès d'un assureur agréé en Belgique, et maintient cette couverture jusqu'à la restitution des clés.",
        "À la première demande du bailleur, et en tout cas annuellement, le preneur produit la preuve de la couverture et du paiement de la prime.",
      ],
    },
    de: {
      title: "Versicherung der Mieterhaftung",
      paragraphs: [
        "Der Mieter versichert seine Haftung für Brand und für Wasserschäden bei einem in Belgien zugelassenen Versicherer und hält diesen Schutz bis zur Rückgabe der Schlüssel aufrecht.",
        "Auf erstes Verlangen des Vermieters, und in jedem Fall jährlich, legt der Mieter den Nachweis des Versicherungsschutzes und der Prämienzahlung vor.",
      ],
    },
    en: {
      title: "Insurance of the tenant's liability",
      paragraphs: [
        "The tenant insures their liability for fire and for water damage with an insurer authorised in Belgium, and keeps that cover in place until the keys are handed back.",
        "On the landlord's first request, and in any event yearly, the tenant produces proof of the cover and of payment of the premium.",
      ],
    },
  },

  smoking_banned: {
    nl: {
      title: "Rookverbod",
      paragraphs: [
        "In de gehuurde woning wordt niet gerookt. Hetzelfde geldt voor de kelders, de trappenhallen en de andere gemeenschappelijke ruimten.",
        "Sporen van rook op de wanden, de plafonds en de vloerbekleding worden bij de plaatsbeschrijving bij uittrede niet als normale slijtage beschouwd.",
      ],
    },
    fr: {
      title: "Interdiction de fumer",
      paragraphs: [
        "Il n'est pas fumé dans le logement loué. Il en va de même des caves, des cages d'escalier et des autres locaux communs.",
        "Les traces de fumée sur les parois, les plafonds et les revêtements de sol ne sont pas considérées comme une usure normale lors de l'état des lieux de sortie.",
      ],
    },
    de: {
      title: "Rauchverbot",
      paragraphs: [
        "In der gemieteten Wohnung wird nicht geraucht. Dasselbe gilt für die Keller, die Treppenhäuser und die übrigen gemeinschaftlichen Räume.",
        "Rauchspuren an den Wänden, den Decken und den Bodenbelägen gelten beim Auszugszustandsbericht nicht als normale Abnutzung.",
      ],
    },
    en: {
      title: "No smoking",
      paragraphs: [
        "There is no smoking in the let dwelling. The same holds for the cellars, the stairwells and the other common rooms.",
        "Traces of smoke on the walls, the ceilings and the floor coverings are not treated as normal wear when the exit inventory is drawn up.",
      ],
    },
  },

  garden_maintenance: {
    nl: {
      title: "Onderhoud van de tuin en herstellingen ten laste van de huurder",
      paragraphs: [
        "De huurder staat in voor het gewone onderhoud van de tuin: het maaien, het snoeien van de hagen, het wieden en het vrijhouden van de afvoeren. Het vellen en het uitsnoeien van bomen, alsook de vernieuwing van de beplanting, behoren de verhuurder toe.",
        "De herstellingen ten laste van de huurder zijn die welke het decreet van 15 maart 2018 en het desbetreffende besluit van de Waalse Regering als kleine herstellingen aanmerken. Alle overige herstellingen, en in het bijzonder die welke uit ouderdom of overmacht voortvloeien, blijven ten laste van de verhuurder.",
      ],
    },
    fr: {
      title: "Entretien du jardin et réparations à charge du preneur",
      paragraphs: [
        "Le preneur assure l'entretien courant du jardin: la tonte, la taille des haies, le désherbage et le dégagement des évacuations. L'abattage et l'élagage des arbres, ainsi que le renouvellement des plantations, incombent au bailleur.",
        "Les réparations à charge du preneur sont celles que le décret du 15 mars 2018 et l'arrêté du Gouvernement wallon pris en exécution de celui-ci rangent parmi les petites réparations. Toutes les autres, et en particulier celles qui résultent de la vétusté ou de la force majeure, restent à charge du bailleur.",
      ],
    },
    de: {
      title: "Gartenpflege und Reparaturen zulasten des Mieters",
      paragraphs: [
        "Der Mieter übernimmt die laufende Pflege des Gartens: das Mähen, das Schneiden der Hecken, das Jäten und das Freihalten der Abläufe. Das Fällen und das Auslichten von Bäumen sowie die Erneuerung der Bepflanzung obliegen dem Vermieter.",
        "Die Reparaturen zulasten des Mieters sind jene, die das Dekret vom 15. März 2018 und der dazu ergangene Erlass der Wallonischen Regierung als kleine Reparaturen einstufen. Alle übrigen, insbesondere jene aus Alterung oder höherer Gewalt, bleiben zulasten des Vermieters.",
      ],
    },
    en: {
      title: "Garden upkeep and repairs charged to the tenant",
      paragraphs: [
        "The tenant takes care of the day to day upkeep of the garden: the mowing, the trimming of hedges, the weeding and the clearing of drains. Felling and thinning trees, and renewing the planting, fall to the landlord.",
        "The repairs charged to the tenant are those the decree of 15 March 2018 and the Walloon Government order made under it classify as small repairs. All the others, and in particular those arising from age or force majeure, stay with the landlord.",
      ],
    },
  },

  inventory_deadline: {
    nl: {
      title: "Datum van de plaatsbeschrijving bij intrede",
      paragraphs: [
        "De plaatsbeschrijving bij intrede wordt tegensprekelijk opgemaakt terwijl de woning nog niet betrokken is, of uiterlijk in de loop van de eerste maand van de bewoning. De partijen leggen de datum vast bij de ondertekening van deze overeenkomst.",
        "De minimale inhoud die artikel 27 van het decreet van 15 maart 2018 oplegt, wordt in de plaatsbeschrijving opgenomen. Deze clausule kan de wettelijke termijn niet verlengen.",
      ],
    },
    fr: {
      title: "Date de l'état des lieux d'entrée",
      paragraphs: [
        "L'état des lieux d'entrée est dressé contradictoirement alors que le logement n'est pas encore occupé, ou au plus tard dans le courant du premier mois de l'occupation. Les parties en fixent la date lors de la signature du présent bail.",
        "Le contenu minimal imposé par l'article 27 du décret du 15 mars 2018 y est repris. La présente clause ne peut prolonger le délai légal.",
      ],
    },
    de: {
      title: "Datum des Einzugszustandsberichts",
      paragraphs: [
        "Der Einzugszustandsbericht wird im Beisein beider Parteien aufgenommen, solange die Wohnung noch nicht bezogen ist, spätestens jedoch im Laufe des ersten Monats der Nutzung. Die Parteien legen den Termin bei der Unterzeichnung dieses Vertrags fest.",
        "Der von Artikel 27 des Dekrets vom 15. März 2018 vorgeschriebene Mindestinhalt wird darin aufgenommen. Diese Klausel kann die gesetzliche Frist nicht verlängern.",
      ],
    },
    en: {
      title: "Date of the entry inventory",
      paragraphs: [
        "The entry inventory is drawn up in both parties' presence while the dwelling is still unoccupied, or at the latest in the course of the first month of occupation. The parties fix the date when they sign this lease.",
        "The minimum content required by article 27 of the decree of 15 March 2018 is included in it. This clause cannot extend the statutory deadline.",
      ],
    },
  },

  tenant_works: {
    nl: {
      title: "Werken uitgevoerd door de huurder",
      paragraphs: [
        "Werken die de structuur, de indeling of de technische uitrusting van de woning raken, mogen enkel worden uitgevoerd met het voorafgaand en schriftelijk akkoord van de verhuurder. Het gewone onderhoud en de herstellingen die op de huurder rusten vallen daar niet onder.",
        "Het akkoord bepaalt of de werken bij het einde van de huur behouden blijven dan wel of de woning in haar oorspronkelijke staat wordt hersteld. Bij gebrek aan een beding daarover kan de verhuurder kiezen, zonder vergoeding voor de huurder.",
      ],
    },
    fr: {
      title: "Travaux réalisés par le preneur",
      paragraphs: [
        "Les travaux touchant à la structure, à la distribution ou à l'équipement technique du logement ne peuvent être réalisés qu'avec l'accord préalable et écrit du bailleur. L'entretien courant et les réparations incombant au preneur n'y sont pas soumis.",
        "L'accord précise si les travaux sont conservés à la fin du bail ou si le logement est remis dans son état d'origine. À défaut de stipulation, le bailleur peut choisir, sans indemnité pour le preneur.",
      ],
    },
    de: {
      title: "Vom Mieter ausgeführte Arbeiten",
      paragraphs: [
        "Arbeiten, die die Struktur, die Aufteilung oder die technische Ausstattung der Wohnung betreffen, dürfen nur mit der vorherigen und schriftlichen Zustimmung des Vermieters ausgeführt werden. Die laufende Instandhaltung und die dem Mieter obliegenden Reparaturen fallen nicht darunter.",
        "Die Zustimmung legt fest, ob die Arbeiten bei Vertragsende erhalten bleiben oder ob die Wohnung in ihren ursprünglichen Zustand zurückversetzt wird. Fehlt eine solche Bestimmung, so kann der Vermieter wählen, ohne Entschädigung für den Mieter.",
      ],
    },
    en: {
      title: "Works carried out by the tenant",
      paragraphs: [
        "Works touching the structure, the layout or the technical equipment of the dwelling may be carried out only with the landlord's prior written agreement. Day to day upkeep and the repairs that fall to the tenant are not covered.",
        "The agreement states whether the works are kept at the end of the lease or whether the dwelling is put back into its original condition. Absent such a term, the landlord may choose, with no payment to the tenant.",
      ],
    },
  },

  house_rules: {
    nl: {
      title:
        "Reglement van inwendige orde en beslissingen van de mede-eigendom",
      paragraphs: [
        "De huurder neemt het reglement van inwendige orde in acht, alsook de beslissingen van de algemene vergadering van de mede-eigendom voor zover zij het gebruik van de woning of van de gemeenschappelijke delen betreffen.",
        "Een kopie van het reglement wordt bij deze overeenkomst gevoegd. De verhuurder bezorgt de huurder de latere wijzigingen zodra hij er kennis van heeft.",
      ],
    },
    fr: {
      title: "Règlement d'ordre intérieur et décisions de la copropriété",
      paragraphs: [
        "Le preneur observe le règlement d'ordre intérieur ainsi que les décisions de l'assemblée générale de la copropriété pour autant qu'elles concernent l'usage du logement ou des parties communes.",
        "Une copie du règlement est jointe au présent bail. Le bailleur transmet au preneur les modifications ultérieures dès qu'il en a connaissance.",
      ],
    },
    de: {
      title: "Hausordnung und Beschlüsse der Eigentümergemeinschaft",
      paragraphs: [
        "Der Mieter beachtet die Hausordnung sowie die Beschlüsse der Eigentümerversammlung, soweit sie die Nutzung der Wohnung oder der gemeinschaftlichen Teile betreffen.",
        "Eine Abschrift der Hausordnung ist diesem Vertrag beigefügt. Der Vermieter übermittelt dem Mieter spätere Änderungen, sobald er davon Kenntnis hat.",
      ],
    },
    en: {
      title: "Internal rules and decisions of the co-ownership",
      paragraphs: [
        "The tenant observes the internal rules and the decisions of the co-ownership's general meeting so far as they concern the use of the dwelling or of the common parts.",
        "A copy of the rules is annexed to this lease. The landlord passes later changes on to the tenant as soon as the landlord knows of them.",
      ],
    },
  },

  student_tacit_renewal: {
    nl: {
      title: "Stilzwijgende verlenging van de studentenhuur",
      paragraphs: [
        "Deze clausule wordt op een Waalse huurovereenkomst niet aangeboden: artikel 80 van het decreet van 15 maart 2018 regelt de duur van de studentenhuur zelf. Zij staat hier enkel opdat elke clausule in elke taal een ingang zou hebben.",
      ],
    },
    fr: {
      title: "Reconduction tacite du bail étudiant",
      paragraphs: [
        "Cette clause n'est pas proposée dans un bail wallon: l'article 80 du décret du 15 mars 2018 règle lui-même la durée du bail étudiant. Elle ne figure ici que pour que chaque clause dispose d'une entrée dans chaque langue.",
      ],
    },
    de: {
      title: "Stillschweigende Verlängerung der Studentenmiete",
      paragraphs: [
        "Diese Klausel wird in einem wallonischen Mietvertrag nicht angeboten: Artikel 80 des Dekrets vom 15. März 2018 regelt die Dauer der Studentenmiete selbst. Sie steht hier nur, damit jede Klausel in jeder Sprache einen Eintrag hat.",
      ],
    },
    en: {
      title: "Tacit renewal of the student lease",
      paragraphs: [
        "This clause is not offered on a Walloon lease: article 80 of the decree of 15 March 2018 governs the term of a student lease itself. It appears here only so that every clause has an entry in every language.",
      ],
    },
  },

  student_separate_charges: {
    nl: {
      title: "Kosten naast de huurprijs",
      paragraphs: [
        "Deze clausule wordt op een Waalse huurovereenkomst niet aangeboden: artikel 3, paragraaf 1, van het decreet van 15 maart 2018 schrijft reeds voor dat de gemeenschappelijke en de persoonlijke lasten afzonderlijk in de overeenkomst worden vermeld. Zij staat hier enkel opdat elke clausule in elke taal een ingang zou hebben.",
      ],
    },
    fr: {
      title: "Charges en sus du loyer",
      paragraphs: [
        "Cette clause n'est pas proposée dans un bail wallon: l'article 3, paragraphe 1er, du décret du 15 mars 2018 impose déjà que les charges communes et les charges privatives figurent distinctement dans le bail. Elle ne figure ici que pour que chaque clause dispose d'une entrée dans chaque langue.",
      ],
    },
    de: {
      title: "Kosten neben der Miete",
      paragraphs: [
        "Diese Klausel wird in einem wallonischen Mietvertrag nicht angeboten: Artikel 3 Paragraf 1 des Dekrets vom 15. März 2018 schreibt bereits vor, dass die gemeinschaftlichen und die privaten Lasten gesondert im Vertrag aufgeführt werden. Sie steht hier nur, damit jede Klausel in jeder Sprache einen Eintrag hat.",
      ],
    },
    en: {
      title: "Charges on top of the rent",
      paragraphs: [
        "This clause is not offered on a Walloon lease: article 3, paragraph 1, of the decree of 15 March 2018 already requires the common charges and the private charges to appear separately in the lease. It appears here only so that every clause has an entry in every language.",
      ],
    },
  },
};
