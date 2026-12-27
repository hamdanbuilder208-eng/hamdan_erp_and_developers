import pytest
from sqlalchemy.orm import Session

from app.crud import land_property as land_crud
from app.crud import partner as partner_crud
from app.schemas.land_property import LandPropertyCreate, LandPropertyPartnerIn, LandPropertyUpdate
from app.schemas.partner import PartnerCreate


@pytest.fixture()
def investor(db: Session):
    return partner_crud.create_partner(db, PartnerCreate(name="Investor A"))


def _plot(**overrides) -> LandPropertyCreate:
    data = dict(
        property_type="Plot",
        area_location="Korangi Industrial Area",
        plot_file_no="A-125",
        size_number=240,
        purchase_rate=1_000_000,
        sale_rate=1_400_000,
    )
    data.update(overrides)
    return LandPropertyCreate(**data)


def test_own_property_has_no_partners(db: Session):
    prop = land_crud.create_land_property(db, _plot())
    assert prop.partners == []
    assert prop.plot_file_no == "A-125"


def test_partnership_by_investment_splits_profit_by_money_put_in(db: Session, investor):
    prop = land_crud.create_land_property(
        db,
        _plot(
            purchase_rate=900_000,
            purchase_expenses=100_000,
            partners=[
                LandPropertyPartnerIn(partner_id=None, investment_amount=600_000),
                LandPropertyPartnerIn(partner_id=investor.id, investment_amount=400_000),
            ],
        ),
    )
    shares = {p.partner_name: float(p.profit_share_percent) for p in prop.partners}
    assert shares == {"Hamdan (Company)": 60, "Investor A": 40}


def test_partnership_custom_shares_must_total_100(db: Session, investor):
    partners = [
        LandPropertyPartnerIn(partner_id=None, investment_amount=500_000, profit_share_percent=60),
        LandPropertyPartnerIn(partner_id=investor.id, investment_amount=500_000, profit_share_percent=30),
    ]
    with pytest.raises(ValueError, match="100%"):
        land_crud.create_land_property(db, _plot(profit_share_method="Custom", partners=partners))

    partners[1].profit_share_percent = 40
    prop = land_crud.create_land_property(db, _plot(profit_share_method="Custom", partners=partners))
    assert [float(p.profit_share_percent) for p in prop.partners] == [60, 40]
    assert [float(p.investment_amount) for p in prop.partners] == [500_000, 500_000]


def test_investments_must_match_total_cost(db: Session, investor):
    with pytest.raises(ValueError, match="must match"):
        land_crud.create_land_property(
            db,
            _plot(
                partners=[
                    LandPropertyPartnerIn(partner_id=None, investment_amount=500_000),
                    LandPropertyPartnerIn(partner_id=investor.id, investment_amount=400_000),
                ]
            ),
        )


def test_partnership_needs_an_investor_and_no_duplicates(db: Session, investor):
    with pytest.raises(ValueError, match="at least one investor"):
        land_crud.create_land_property(
            db, _plot(partners=[LandPropertyPartnerIn(partner_id=None, investment_amount=1_000_000)])
        )
    with pytest.raises(ValueError, match="twice"):
        land_crud.create_land_property(
            db,
            _plot(
                partners=[
                    LandPropertyPartnerIn(partner_id=investor.id, investment_amount=500_000),
                    LandPropertyPartnerIn(partner_id=investor.id, investment_amount=500_000),
                ]
            ),
        )


def test_editing_ownership_and_recording_sale(db: Session, investor):
    prop = land_crud.create_land_property(
        db,
        _plot(
            partners=[
                LandPropertyPartnerIn(partner_id=None, investment_amount=500_000),
                LandPropertyPartnerIn(partner_id=investor.id, investment_amount=500_000),
            ]
        ),
    )

    # A status-only change leaves the owners as they are.
    prop = land_crud.update_land_property(
        db,
        prop,
        LandPropertyUpdate(
            status="Sold", sale_rate=1_400_000, sale_expenses=50_000, buyer_name="Mr. Buyer"
        ),
    )
    assert len(prop.partners) == 2
    assert float(prop.sale_expenses) == 50_000
    assert prop.buyer_name == "Mr. Buyer"

    # Back to the company's alone.
    prop = land_crud.update_land_property(db, prop, LandPropertyUpdate(partners=[]))
    assert prop.partners == []
