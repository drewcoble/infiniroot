import bracketClasses from "@shared/glass/TournamentBracket.module.css";
import classes from "./KeyGame.module.css";

// What the burlywood highlight means, chart-legend style: a tiny key tile
// and its label.
export function KeyLegend() {
  return (
    <div className={`${bracketClasses.note} ${classes.legend}`}>
      <span className={`${classes.tint} ${classes.swatch}`} />
      Key matchup
    </div>
  );
}
