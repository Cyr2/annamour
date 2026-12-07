/**
 * Errors the person can do something about. Their message is shown as is,
 * so it is in French and says what to do next.
 */
export class UserFacingError extends Error {
  /** Never 502 or 504: Cloudflare replaces those with its own page, and the person never reads our message. */
  readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 422 | 429 | 503;

  constructor(message: string, status: UserFacingError["status"]) {
    super(message);
    this.name = new.target.name;
    this.status = status;
  }
}

export class BadRequestError extends UserFacingError {
  constructor(message: string) {
    super(message, 400);
  }
}

export class NotSignedInError extends UserFacingError {
  constructor() {
    super("Connecte-toi d'abord avec ta clé de 4 mots.", 401);
  }
}

export class InvalidKeyError extends UserFacingError {
  constructor() {
    super("Ces 4 mots ne correspondent à aucun compte. Vérifie chaque mot et réessaie.", 401);
  }
}

export class TooManyAttemptsError extends UserFacingError {
  constructor(message = "Trop d'essais. Réessaie dans une heure, ou scanne le QR code d'un appareil déjà connecté.") {
    super(message, 429);
  }
}

export class InvalidLinkTokenError extends UserFacingError {
  constructor() {
    super("Ce QR code a expiré ou a déjà servi. Affiches-en un nouveau sur ton autre appareil.", 401);
  }
}

export class PasskeyError extends UserFacingError {
  constructor() {
    super("Cette passkey n'a pas été reconnue. Réessaie, ou connecte-toi avec tes 4 mots.", 401);
  }
}

export class NotYoursToDeleteError extends UserFacingError {
  constructor() {
    super("Seule la personne qui a créé cette séance peut la supprimer pour tout le monde. Tu peux la quitter.", 403);
  }
}

export class NotFoundError extends UserFacingError {
  constructor(message: string) {
    super(message, 404);
  }
}

export class TooManyEpisodesError extends UserFacingError {
  constructor() {
    super("Cette séance a déjà son lot d'épisodes : crée une nouvelle séance pour la suite.", 409);
  }
}

export class LiveSeanceError extends UserFacingError {
  constructor() {
    super("Un direct se regarde seul : crée une autre séance pour la suite.", 409);
  }
}

export class SeanceInUseError extends UserFacingError {
  constructor() {
    super("Quelqu'un regarde encore cette séance : elle se terminera quand tout le monde l'aura quittée.", 409);
  }
}

export class UnknownTvCodeError extends UserFacingError {
  constructor() {
    super("Ce code ne correspond à aucune TV. Vérifie les 6 caractères affichés sur l'écran.", 404);
  }
}

export class ExpiredTvCodeError extends UserFacingError {
  constructor() {
    super("Ce code a expiré. Affiche un nouveau code sur la TV, puis réessaie.", 410);
  }
}

export class CatalogUnavailableError extends UserFacingError {
  constructor() {
    super("La recherche n'est pas branchée sur ce serveur : colle le lien de la vidéo à la place.", 503);
  }
}

export class CatalogUnreachableError extends UserFacingError {
  constructor() {
    super("Naka ne répond pas. Réessaie dans un instant, ou colle le lien de la vidéo.", 503);
  }
}

export class CatalogAccountError extends UserFacingError {
  constructor() {
    super("Le compte Naka du serveur est déconnecté : mets à jour NAKA_TOKEN dans Coolify.", 503);
  }
}

export class CatalogCaptchaError extends UserFacingError {
  constructor() {
    super(
      "Naka demande en ce moment une vérification anti-robot pour lancer une vidéo. Colle le lien de la vidéo à la place.",
      503,
    );
  }
}

export class CatalogBusyError extends UserFacingError {
  constructor() {
    super("Beaucoup de recherches d'un coup : réessaie dans une minute.", 429);
  }
}

export class NoVideoError extends UserFacingError {
  constructor() {
    super("Ce titre n'a pas encore de vidéo sur Naka. Choisis-en un autre.", 404);
  }
}

export class UsedTvCodeError extends UserFacingError {
  constructor() {
    super("Ce code a déjà servi. Si la TV n'est pas connectée, affiches-en un nouveau.", 409);
  }
}

export class InvalidCircleInviteError extends UserFacingError {
  constructor() {
    super("Ce lien d'invitation a expiré. Demande-en un nouveau à quelqu'un du cercle.", 410);
  }
}

export class NotTwinCirclesError extends UserFacingError {
  constructor() {
    super(
      "Ces deux cercles n'ont pas exactement les mêmes personnes : on ne peut réunir que deux cercles identiques.",
      409,
    );
  }
}

export class PushUnavailableError extends UserFacingError {
  constructor() {
    super("Les notifications ne sont pas activées sur ce serveur : l'heure prévue reste visible sur la séance.", 503);
  }
}

export class NameNotFromCirclesError extends UserFacingError {
  constructor() {
    super("Garde le nom de l'un des deux cercles.", 400);
  }
}
