export enum OpacityLevel {
  HIGH = "high",
  MEDIUM = "medium",
  LOW = "low",
}

export enum SpeedLevel {
  HIGH = "high",
  MEDIUM = "medium",
  LOW = "low",
}

export enum SizeLevel {
  LARGE = "large",
  MEDIUM = "medium",
  SMALL = "small",
}

export interface Settings {
  commentsVisible: boolean;
  commentOpacity: OpacityLevel;
  commentSpeed: SpeedLevel;
  commentSize: SizeLevel;
}
